<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Drive\DriveShareService;
use App\Services\Jmap\FileShares\FileShareState;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;

/**
 * FileShare/revokePublic (#3223): revokes every public link the caller owns on a path or
 * below it, in one transaction, replacing `POST /files/shares/public/revoke-all`. Argument
 * `path` (required, a path the caller owns, else `forbidden`). Answers `revokedCount`,
 * `shareIds` and the FileShare `oldState`/`newState`.
 *
 * Not a FileShare/query plus destroy: the route also revoked links whose owner lost reach
 * of the path for a while, and those are not in the caller's FileShare view.
 */
final class FileShareRevokePublicMethod implements JmapMethodInterface
{
    public function __construct(
        private readonly DriveShareService $shares,
        private readonly FileShareState $state,
    ) {}

    public static function name(): string
    {
        return 'FileShare/revokePublic';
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
        $path = $args['path'] ?? null;
        if (! is_string($path) || trim($path) === '') {
            throw new JmapMethodException('invalidArguments', 'path is required.');
        }
        $old = $this->state->current($username);
        $result = $this->shares->revokeAllPublicUnderPath($username, $path);
        $new = $this->state->fresh($username);
        $this->state->remember($username, $old);
        $this->state->remember($username, $new);

        return [
            'accountId' => $username,
            'oldState' => $old->state,
            'newState' => $new->state,
            'revokedCount' => $result['revokedCount'],
            'shareIds' => $result['shareIds'],
        ];
    }
}
