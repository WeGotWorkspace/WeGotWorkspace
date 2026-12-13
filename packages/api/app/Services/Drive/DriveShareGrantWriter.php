<?php

declare(strict_types=1);

namespace App\Services\Drive;

use App\Exceptions\ApiHttpException;
use App\Models\DriveShare;
use App\Models\DriveShareGrant;
use App\Services\Guest\GuestGrantLoss;
use App\Services\Guest\GuestInvitePolicy;
use App\Services\Guest\GuestUsername;
use App\Services\Teams\TeamColleagues;
use App\Storage\StoragePaths;
use Illuminate\Support\Str;

/**
 * Writes member, group, and email grants onto an existing share.
 */
final class DriveShareGrantWriter
{
    public function __construct(
        private StoragePaths $paths,
        private DriveShareRules $rules,
        private TeamColleagues $colleagues,
        private GuestInvitePolicy $guestInvites,
        private GuestGrantLoss $guestGrantLoss,
    ) {}

    /**
     * `$caller` is the signed-in user. A user who shares no Team with the caller, or a Team the
     * caller is not in, is refused like an unknown user or Team (Epic #1915), admins included.
     * Revoking by name (`null`) is not gated: it answers the same for anyone, as it does today
     * for an unknown name, and an owner can always take access away.
     *
     * @param  array<string, mixed>  $shareWith
     */
    public function mergeShareWith(DriveShare $share, array $shareWith, string $caller): void
    {
        $isNotePath = $this->paths->isNotePath((string) $share->path);

        foreach ($shareWith as $principalId => $grantValue) {
            $principalId = trim((string) $principalId);
            if ($principalId === '') {
                throw new ApiHttpException(400, 'shareWith principal id must not be empty.', 'bad_request');
            }

            $isEmail = filter_var($principalId, FILTER_VALIDATE_EMAIL) !== false;
            $groupSlug = $this->rules->parseGroupPrincipalKey($principalId);

            if ($grantValue === null) {
                if ($isEmail) {
                    DriveShareGrant::query()
                        ->where('share_id', $share->id)
                        ->where('grantee_type', 'email')
                        ->where('grantee_email', strtolower($principalId))
                        ->delete();
                } elseif ($groupSlug !== null) {
                    DriveShareGrant::query()
                        ->where('share_id', $share->id)
                        ->where('grantee_type', 'group')
                        ->where('grantee_group', $groupSlug)
                        ->delete();
                } else {
                    DriveShareGrant::query()
                        ->where('share_id', $share->id)
                        ->where('grantee_type', 'user')
                        ->where('grantee_user', strtolower($principalId))
                        ->delete();
                    $this->guestGrantLoss->endSessionsWithoutGrants([strtolower($principalId)]);
                }

                continue;
            }
            if (! is_array($grantValue)) {
                throw new ApiHttpException(400, 'shareWith grant must be an object or null.', 'bad_request');
            }

            if ($isNotePath && $isEmail) {
                throw new ApiHttpException(400, 'Email invites are not supported for note paths.', 'bad_request');
            }

            $rawAccess = strtolower(trim((string) ($grantValue['access'] ?? '')));
            if ($isNotePath) {
                $this->rules->assertNotePathAccessAllowed($rawAccess);
            }
            $access = $this->rules->normalizeAccess($rawAccess);
            if (! $isNotePath) {
                $this->rules->assertCommentReviewApplicable($share->path, $access);
            }

            if ($isEmail) {
                $this->guestInvites->assertMayInvite($caller, (string) $share->path, $access);
                $this->upsertEmailGrant($share, strtolower($principalId), $access);

                continue;
            }

            if ($groupSlug !== null) {
                $this->rules->assertGroupExists($groupSlug);
                if (! $this->colleagues->isOwnTeam($caller, $groupSlug)) {
                    throw DriveShareRules::unknownGroup();
                }
                $this->upsertGroupGrant($share, $groupSlug, $access);

                continue;
            }

            if (GuestUsername::isGuest($principalId) && $this->updateGuestGrant($caller, $share, strtolower($principalId), $access)) {
                continue;
            }

            if (! $this->colleagues->sharesTeamIgnoringAdminRole($caller, $principalId)) {
                throw new ApiHttpException(400, 'Unknown user.', 'bad_request');
            }

            /** @var DriveShareGrant|null $grant */
            $grant = DriveShareGrant::query()
                ->where('share_id', $share->id)
                ->where('grantee_type', 'user')
                ->where('grantee_user', strtolower($principalId))
                ->first();

            if ($grant === null) {
                $grant = new DriveShareGrant;
                $grant->id = (string) Str::uuid();
                $grant->share_id = (string) $share->id;
                $grant->grantee_type = 'user';
                $grant->grantee_user = strtolower($principalId);
            }

            $grant->access = $access;
            $grant->status = 'active';
            $grant->save();
        }
    }

    /**
     * Email invite grant. $rotatePending is the resend path (POST /invites):
     * a still-pending grant gets a new token and expiry. A shareWith merge
     * leaves it false, so a live invite link stays put. An already-expired
     * pending token is rotated either way; that link was already dead, and
     * the replacement is not returned on the merge response.
     */
    public function upsertEmailInviteGrant(
        DriveShare $share,
        string $email,
        string $access,
        bool $rotatePending = false,
    ): DriveShareGrant {
        /** @var DriveShareGrant|null $grant */
        $grant = DriveShareGrant::query()
            ->where('share_id', $share->id)
            ->where('grantee_email', $email)
            ->lockForUpdate()
            ->first();

        if ($grant !== null && $grant->status === 'active') {
            throw new ApiHttpException(409, 'Guest already has access.', 'share_conflict');
        }

        if ($grant === null) {
            $grant = new DriveShareGrant;
            $grant->id = (string) Str::uuid();
            $grant->share_id = (string) $share->id;
            $grant->grantee_type = 'email';
            $grant->grantee_email = $email;
            $grant->status = 'pending';
            $grant->issueInviteToken();
        } elseif ($grant->status === 'revoked') {
            $grant->grantee_type = 'email';
            $grant->grantee_user = null;
            $grant->status = 'pending';
            $grant->issueInviteToken();
        } elseif ($rotatePending || ($grant->invite_expires_at?->isPast() ?? false)) {
            $grant->issueInviteToken();
        }

        $grant->access = $access;
        $grant->save();

        return $grant;
    }

    private function upsertGroupGrant(DriveShare $share, string $slug, string $access): void
    {
        /** @var DriveShareGrant|null $grant */
        $grant = DriveShareGrant::query()
            ->where('share_id', $share->id)
            ->where('grantee_type', 'group')
            ->where('grantee_group', $slug)
            ->first();

        if ($grant === null) {
            $grant = new DriveShareGrant;
            $grant->id = (string) Str::uuid();
            $grant->share_id = (string) $share->id;
            $grant->grantee_type = 'group';
            $grant->grantee_group = $slug;
        }

        $grant->access = $access;
        $grant->status = 'active';
        $grant->save();
    }

    /**
     * A guest is no colleague, so only a guest who already accepted an invitation to this share
     * can have their access changed here. The caller needs the same right as to invite: never
     * `full`, and on a Team item only a team admin of that Team (Epic #2840).
     */
    private function updateGuestGrant(string $caller, DriveShare $share, string $username, string $access): bool
    {
        /** @var DriveShareGrant|null $grant */
        $grant = DriveShareGrant::query()
            ->where('share_id', $share->id)
            ->where('grantee_type', 'user')
            ->where('grantee_user', $username)
            ->where('status', 'active')
            ->first();
        if ($grant === null) {
            return false;
        }
        $this->guestInvites->assertMayInvite($caller, (string) $share->path, $access);
        $grant->access = $access;
        $grant->save();

        return true;
    }

    private function upsertEmailGrant(DriveShare $share, string $email, string $access): void
    {
        $this->upsertEmailInviteGrant($share, $email, $access);
    }
}
