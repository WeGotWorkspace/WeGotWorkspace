<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;
use App\Models\DriveShareGrant;
use App\Services\Drive\DriveShareService;
use App\Services\Drive\DriveShareShareeCheck;
use App\Services\Guest\GuestDocumentInvites;
use App\Services\Jmap\FileShares\FileShareState;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\RunsFileShareSet;

/**
 * FileShareInvite/set (#3223): email invitations to a share for people from outside,
 * replacing `POST /files/shares/{id}/invites`, `POST .../invites/{inviteId}/resend` and
 * `DELETE .../invites/{inviteId}`. Pending invitations are read as the `invites` property
 * of their FileShare, and their writes move the FileShare state.
 *
 * - create: `shareId`, `email`, `access`. `created` has the invitation with `mailed`,
 *   `existingAccount` and, only when no mail went out, the one-time `inviteLink`.
 * - update: `{"resend": true}` issues a new token and expiry and sends it again; `updated`
 *   has the same fields as a create.
 * - destroy: revokes the pending invitation.
 *
 * Every entry runs through the GuestDocumentInvites or DriveShareService call the route
 * made, with the same owner-only rule: a sharee of the share is `forbidden`, anyone else
 * (and an invitation that is not pending) is `notFound`.
 */
final class FileShareInviteSetMethod implements JmapMethodInterface
{
    use RunsFileShareSet;

    public function __construct(
        private readonly GuestDocumentInvites $invites,
        private readonly DriveShareService $shares,
        private readonly DriveShareShareeCheck $sharees,
        private readonly FileShareState $state,
    ) {}

    public static function name(): string
    {
        return 'FileShareInvite/set';
    }

    public static function capability(): string
    {
        return JmapCapabilities::FILESHARE;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        return $this->runFileShareSet(
            $username,
            $args,
            create: fn (mixed $payload): array => $this->create($username, $payload),
            update: function (string $inviteId, mixed $patch) use ($username): array {
                if (! is_array($patch) || array_keys($patch) !== ['resend'] || $patch['resend'] !== true) {
                    throw new ApiHttpException(400, 'The only change to an invitation is {"resend": true}.', 'invalidProperties', invalidProperties: array_map('strval', array_keys(is_array($patch) ? $patch : [])));
                }
                $shareId = $this->managedShareOf($username, $inviteId);

                return ['shareId' => $shareId, ...$this->invites->resend($username, $shareId, $inviteId)];
            },
            destroy: fn (string $inviteId) => $this->shares->revokeInvite($username, $this->managedShareOf($username, $inviteId), $inviteId),
        );
    }

    /**
     * @return array<string, mixed>
     */
    private function create(string $username, mixed $payload): array
    {
        if (! is_array($payload) || ($payload !== [] && array_is_list($payload))) {
            throw new ApiHttpException(400, 'A FileShareInvite create must be an object.', 'bad_request');
        }
        $unknown = array_values(array_diff(array_map('strval', array_keys($payload)), ['shareId', 'email', 'access']));
        if ($unknown !== []) {
            throw new ApiHttpException(400, 'Properties that cannot be set: '.implode(', ', $unknown).'.', 'invalidProperties', invalidProperties: $unknown);
        }
        $shareId = $payload['shareId'] ?? null;
        if (! is_string($shareId) || $shareId === '') {
            throw new ApiHttpException(400, 'shareId is required.', 'invalidProperties', invalidProperties: ['shareId']);
        }
        $this->assertNotSharee($username, $shareId);

        return ['shareId' => $shareId, ...$this->invites->invite($username, $shareId, $payload)];
    }

    /**
     * The share a pending invitation belongs to, after the owner-only rule. The service call
     * that follows checks again that the caller owns that share.
     */
    private function managedShareOf(string $username, string $inviteId): string
    {
        /** @var DriveShareGrant|null $grant */
        $grant = DriveShareGrant::query()
            ->where('id', $inviteId)
            ->where('grantee_type', 'email')
            ->where('status', 'pending')
            ->first(['share_id']);
        if ($grant === null) {
            throw new ApiHttpException(404, 'Invite not found.', 'not_found');
        }
        $shareId = (string) $grant->share_id;
        $this->assertNotSharee($username, $shareId);

        return $shareId;
    }

    private function assertNotSharee(string $username, string $shareId): void
    {
        if ($this->sharees->isShareeOf($username, $shareId)) {
            throw new ApiHttpException(403, 'Only the share owner can manage this share.', 'forbidden');
        }
    }
}
