<?php

declare(strict_types=1);

namespace App\Services\Jmap\FileShares;

use App\Models\DriveShare;
use App\Services\Drive\DriveSharePresenter;
use App\Services\Drive\DriveShareService;
use App\Services\Guest\GuestDocumentInvites;

/**
 * The FileShare objects of one user (#3223), built from the same reads as the share routes
 * they replace: the shares the user owns ({@see DriveShareService::listForOwner()}, with their
 * pending invitations) and the shares granted to the user ({@see DriveShareService::sharedWithMe()}).
 *
 * One shape for both. An owned share has `isOwner: true`, its `shareWith` and `invites`;
 * a share granted to the user has `isOwner: false`, the user's own access as
 * `defaultAccess`, and `viaGroup`, `entry` and `fileNodeId` as the shared-with-me row had.
 * Owned shares come first, newest change first; granted shares follow in the
 * shared-with-me order.
 */
final class FileShareReader
{
    public function __construct(
        private readonly DriveShareService $shares,
        private readonly DriveSharePresenter $presenter,
        private readonly GuestDocumentInvites $invites,
    ) {}

    /**
     * @return array<string, array<string, mixed>> id => FileShare, in list order
     */
    public function all(string $username): array
    {
        return $this->owned($username) + $this->sharedWithMe($username);
    }

    /**
     * @return array<string, array<string, mixed>>
     */
    public function owned(string $username, ?string $path = null): array
    {
        $owned = $this->shares->ownedLiveShares($username, $path);
        $invites = $this->invites->pendingByShareId(array_map(static fn (DriveShare $share): string => (string) $share->id, $owned));

        $out = [];
        foreach ($owned as $share) {
            $id = (string) $share->id;
            $out[$id] = [
                ...$this->presenter->serializeShareForOwner($share),
                'isOwner' => true,
                'viaGroup' => null,
                'entry' => null,
                'fileNodeId' => null,
                'invites' => $invites[$id] ?? [],
            ];
        }

        return $out;
    }

    /**
     * @return array<string, array<string, mixed>>
     */
    public function sharedWithMe(string $username): array
    {
        $out = [];
        foreach ($this->shares->sharedWithMe($username) as $row) {
            /** @var array<string, mixed> $share */
            $share = $row['share'];
            $id = (string) $share['id'];
            $out[$id] = [
                ...$share,
                'isOwner' => false,
                'viaGroup' => $row['viaGroup'] ?? null,
                'entry' => $row['entry'] ?? null,
                'fileNodeId' => $row['fileNodeId'] ?? null,
                'invites' => [],
            ];
        }

        return $out;
    }
}
