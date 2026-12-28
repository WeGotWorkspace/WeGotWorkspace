<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;
use App\Services\Drive\DriveShareService;
use App\Services\Drive\DriveShareShareeCheck;
use App\Services\Guest\GuestDocumentInvites;
use App\Services\Jmap\FileShares\FileShareState;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapSetErrors;
use App\Services\Jmap\Methods\Concerns\ValidatesSetArguments;

/**
 * FileShare/set (#3223), replacing `POST`, `PATCH` and `DELETE /files/shares[/{id}]`. Every
 * entry runs through the same DriveShareService call the route made, with the same checks:
 * path ownership and Team/Project scope on create, owner-only management (a sharee of the
 * share is `forbidden`, anyone else `notFound`), the public access cap, comment rules and
 * note-path rules. The route's 400s are `invalidProperties`, its 409 is `stateMismatch`.
 *
 * - create: `path`, `kind`, `defaultAccess`, `expiresAt`, `password`, `shareWith`.
 * - update: `defaultAccess`, `expiresAt`, `password`, `shareWith` (the whole map, or one
 *   entry as `shareWith/<principal>`, null removing it), and `updatedAt`, which is the
 *   precondition the route required: the share's current `updatedAt`, or `stateMismatch`.
 * - destroy: revokes the share (its invitations and guest sessions end with it).
 *
 * `created` and `updated` carry the whole owner view, so the client has the new `updatedAt`.
 */
final class FileShareSetMethod implements JmapMethodInterface
{
    use ValidatesSetArguments;

    private const CREATE_PROPERTIES = ['path', 'kind', 'defaultAccess', 'expiresAt', 'password', 'shareWith'];

    private const UPDATE_PROPERTIES = ['defaultAccess', 'expiresAt', 'password', 'shareWith', 'updatedAt'];

    public function __construct(
        private readonly DriveShareService $shares,
        private readonly DriveShareShareeCheck $sharees,
        private readonly GuestDocumentInvites $invites,
        private readonly FileShareState $state,
    ) {}

    public static function name(): string
    {
        return 'FileShare/set';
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
                $created[(string) $creationId] = $this->ownerView($this->shares->createShare($username, self::createInput($payload)));
            } catch (ApiHttpException $e) {
                $notCreated[(string) $creationId] = self::setError($e);
            } catch (\Throwable $e) {
                $notCreated[(string) $creationId] = JmapSetErrors::serverFail($e);
            }
        }

        $updated = [];
        $notUpdated = [];
        foreach ($update as $shareId => $patch) {
            $shareId = (string) $shareId;
            try {
                $this->assertNotSharee($username, $shareId);
                $input = $this->updateInput($username, $shareId, $patch);
                $updated[$shareId] = $this->ownerView($this->shares->updateShare($username, $shareId, $input));
            } catch (ApiHttpException $e) {
                $notUpdated[$shareId] = self::setError($e);
            } catch (\Throwable $e) {
                $notUpdated[$shareId] = JmapSetErrors::serverFail($e);
            }
        }

        $destroyed = [];
        $notDestroyed = [];
        foreach ($destroy as $shareId) {
            if (! is_string($shareId) || $shareId === '') {
                continue;
            }
            try {
                $this->assertNotSharee($username, $shareId);
                $this->shares->revokeShare($username, $shareId);
                $destroyed[] = $shareId;
            } catch (ApiHttpException $e) {
                $notDestroyed[$shareId] = self::setError($e);
            } catch (\Throwable $e) {
                $notDestroyed[$shareId] = JmapSetErrors::serverFail($e);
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
     * The service's SetError, with the share codes the generic map does not know.
     *
     * @return array<string, mixed>
     */
    public static function setError(ApiHttpException $e): array
    {
        $type = match ($e->errorCode()) {
            'share_conflict' => 'stateMismatch',
            'comment_not_applicable' => 'invalidProperties',
            'drive_root', 'project_folder' => 'forbidden',
            default => null,
        };
        if ($type === null) {
            return JmapSetErrors::fromApiException($e);
        }
        $error = ['type' => $type, 'description' => $e->getMessage()];
        if ($type === 'invalidProperties') {
            $error['properties'] = $e->invalidProperties();
        }

        return $error;
    }

    /**
     * Only the owner manages a share: a sharee is refused with `forbidden`, as the route
     * answered 403. Anyone else falls through to the service's `notFound`.
     */
    private function assertNotSharee(string $username, string $shareId): void
    {
        if ($this->sharees->isShareeOf($username, $shareId)) {
            throw new ApiHttpException(403, 'Only the share owner can manage this share.', 'forbidden');
        }
    }

    /**
     * @param  array<string, mixed>  $share  serializeShareForOwner()
     * @return array<string, mixed>
     */
    private function ownerView(array $share): array
    {
        $id = (string) $share['id'];

        return [
            ...$share,
            'isOwner' => true,
            'viaGroup' => null,
            'entry' => null,
            'fileNodeId' => null,
            'invites' => $this->invites->pendingByShareId([$id])[$id] ?? [],
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private static function createInput(mixed $payload): array
    {
        if (! is_array($payload) || ($payload !== [] && array_is_list($payload))) {
            throw new ApiHttpException(400, 'A FileShare create must be an object.', 'bad_request');
        }
        $unknown = array_values(array_diff(array_map('strval', array_keys($payload)), self::CREATE_PROPERTIES));
        if ($unknown !== []) {
            throw new ApiHttpException(400, 'Properties that cannot be set: '.implode(', ', $unknown).'.', 'invalidProperties', invalidProperties: $unknown);
        }

        return $payload;
    }

    /**
     * The route's PATCH body from a PatchObject. `shareWith/<principal>` entries merge as the
     * route merged `shareWith`; a whole `shareWith` replaces the map, so entries it leaves out
     * are removed.
     *
     * @return array<string, mixed>
     */
    private function updateInput(string $username, string $shareId, mixed $patch): array
    {
        if (! is_array($patch) || ($patch !== [] && array_is_list($patch))) {
            throw new ApiHttpException(400, 'A FileShare patch must be an object.', 'bad_request');
        }
        $input = [];
        $shareWith = null;
        $unknown = [];
        foreach ($patch as $key => $value) {
            $key = (string) $key;
            if (str_starts_with($key, 'shareWith/')) {
                $principal = str_replace(['~1', '~0'], ['/', '~'], substr($key, strlen('shareWith/')));
                if ($principal === '') {
                    throw new ApiHttpException(400, 'Invalid patch path: '.$key, 'invalidPatch');
                }
                $shareWith ??= [];
                $shareWith[$principal] = $value;

                continue;
            }
            if (! in_array($key, self::UPDATE_PROPERTIES, true)) {
                $unknown[] = $key;

                continue;
            }
            if ($key === 'shareWith') {
                if ($value !== null && (! is_array($value) || ($value !== [] && array_is_list($value)))) {
                    throw new ApiHttpException(400, 'shareWith must be an object or null.', 'invalidProperties', invalidProperties: ['shareWith']);
                }
                $current = $this->shares->getShareForOwner($username, $shareId)['shareWith'] ?? [];
                $replacement = [];
                foreach (array_keys(is_array($current) ? $current : []) as $principal) {
                    $replacement[(string) $principal] = null;
                }
                foreach (is_array($value) ? $value : [] as $principal => $grant) {
                    $replacement[(string) $principal] = $grant;
                }
                $shareWith = [...($shareWith ?? []), ...$replacement];

                continue;
            }
            $input[$key] = $value;
        }
        if ($unknown !== []) {
            throw new ApiHttpException(400, 'Properties that cannot be changed: '.implode(', ', $unknown).'.', 'invalidProperties', invalidProperties: $unknown);
        }
        if ($shareWith !== null) {
            $input['shareWith'] = $shareWith;
        }

        return $input;
    }
}
