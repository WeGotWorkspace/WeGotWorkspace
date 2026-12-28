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
use App\Services\Jmap\JmapSetErrors;
use App\Services\Jmap\Methods\Concerns\ValidatesSetArguments;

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
    use ValidatesSetArguments;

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
        $old = $this->state->current($username);
        $this->guardIfInState($args, $old->state);
        [$create, $update, $destroy] = $this->setOperations($args);

        $created = [];
        $notCreated = [];
        foreach ($create as $creationId => $payload) {
            try {
                $created[(string) $creationId] = $this->create($username, $payload);
            } catch (ApiHttpException $e) {
                $notCreated[(string) $creationId] = FileShareSetMethod::setError($e);
            } catch (\Throwable $e) {
                $notCreated[(string) $creationId] = JmapSetErrors::serverFail($e);
            }
        }

        $updated = [];
        $notUpdated = [];
        foreach ($update as $inviteId => $patch) {
            $inviteId = (string) $inviteId;
            try {
                if (! is_array($patch) || array_keys($patch) !== ['resend'] || $patch['resend'] !== true) {
                    throw new ApiHttpException(400, 'The only change to an invitation is {"resend": true}.', 'invalidProperties', invalidProperties: array_map('strval', array_keys(is_array($patch) ? $patch : [])));
                }
                $shareId = $this->managedShareOf($username, $inviteId);
                $updated[$inviteId] = ['shareId' => $shareId, ...$this->invites->resend($username, $shareId, $inviteId)];
            } catch (ApiHttpException $e) {
                $notUpdated[$inviteId] = FileShareSetMethod::setError($e);
            } catch (\Throwable $e) {
                $notUpdated[$inviteId] = JmapSetErrors::serverFail($e);
            }
        }

        $destroyed = [];
        $notDestroyed = [];
        foreach ($destroy as $inviteId) {
            if (! is_string($inviteId) || $inviteId === '') {
                continue;
            }
            try {
                $this->shares->revokeInvite($username, $this->managedShareOf($username, $inviteId), $inviteId);
                $destroyed[] = $inviteId;
            } catch (ApiHttpException $e) {
                $notDestroyed[$inviteId] = FileShareSetMethod::setError($e);
            } catch (\Throwable $e) {
                $notDestroyed[$inviteId] = JmapSetErrors::serverFail($e);
            }
        }

        $new = $this->state->fresh($username);
        $this->state->remember($username, $old);
        $this->state->remember($username, $new);

        return [
            'accountId' => $username,
            'oldState' => $old->state,
            'newState' => $new->state,
            'created' => $created === [] ? null : $created,
            'updated' => $updated === [] ? null : $updated,
            'destroyed' => $destroyed === [] ? null : $destroyed,
            'notCreated' => $notCreated === [] ? null : $notCreated,
            'notUpdated' => $notUpdated === [] ? null : $notUpdated,
            'notDestroyed' => $notDestroyed === [] ? null : $notDestroyed,
        ];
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
