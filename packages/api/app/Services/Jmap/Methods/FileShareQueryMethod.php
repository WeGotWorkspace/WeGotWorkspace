<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Drive\DriveSharePathScope;
use App\Services\Drive\DriveShareService;
use App\Services\Jmap\FileShares\FileShareState;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\HandlesQueryArguments;

/**
 * FileShare/query (#3223) in the FileShare/get order: owned shares newest change first, then
 * the shares granted to the caller. Filters:
 *
 * - `isOwner` (boolean): only owned shares (the old `GET /files/shares`) or only granted ones
 *   (the old `GET /files/shared-with-me`).
 * - `path` (string): only shares on exactly this path (the old `?path=`).
 *
 * No sort; `queryChanges` is not offered (`canCalculateChanges: false`).
 */
final class FileShareQueryMethod implements JmapMethodInterface
{
    use HandlesQueryArguments;

    public function __construct(
        private readonly DriveShareService $shares,
        private readonly DriveSharePathScope $scope,
        private readonly FileShareState $state,
    ) {}

    public static function name(): string
    {
        return 'FileShare/query';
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
        $filter = $this->queryFilter($args, ['isOwner', 'path']);
        $this->rejectQuerySort($args);
        [$position, $limit] = $this->queryWindowArguments($args);

        $isOwner = $filter['isOwner'] ?? null;
        if ($isOwner !== null && ! is_bool($isOwner)) {
            throw new JmapMethodException('invalidArguments', 'filter.isOwner must be a boolean.');
        }
        $path = $filter['path'] ?? null;
        if ($path !== null && (! is_string($path) || trim($path) === '')) {
            throw new JmapMethodException('invalidArguments', 'filter.path must be a non-empty string.');
        }
        $path = $path !== null ? $this->scope->normalize($path) : null;

        $snapshot = $this->state->current($username);
        $ids = [];
        if ($isOwner !== false) {
            foreach ($this->shares->ownedLiveShares($username, $path) as $share) {
                $ids[(string) $share->id] = true;
            }
        }
        if ($isOwner !== true) {
            // A share the caller owns can also reach them as a grant (shared with their own
            // Team). `isOwner: false` means shared with me by someone else, so it stays out.
            $owned = [];
            if ($isOwner === false) {
                foreach ($this->shares->ownedLiveShares($username, $path) as $share) {
                    $owned[(string) $share->id] = true;
                }
            }
            foreach ($this->shares->sharedWithMeGrants($username) as $selected) {
                if ($path !== null && $this->scope->normalize((string) $selected['share']->path) !== $path) {
                    continue;
                }
                $id = (string) $selected['share']->id;
                if (! isset($owned[$id])) {
                    $ids[$id] ??= true;
                }
            }
        }
        $this->state->remember($username, $snapshot);

        return $this->queryResponse($username, $snapshot->state, array_map('strval', array_keys($ids)), $position, $limit);
    }
}
