<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Http\RateLimiting\VersionRateLimiters;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Versions\FileVersionJmap;
use App\Services\Versions\VersionAccess;
use App\Services\Versions\VersionHistory;

/**
 * FileVersion/restore (#3225, WGW method): the server restore, used when no
 * editor is open. `{accountId, id}` writes that version's text into the file
 * through the outside-write path (an open editor applies it) and answers
 * `{restored, beforeRestoreVersionId, oldState, newState}`.
 *
 * A method, not an update: a restore writes the file and seals up to two new
 * versions (`before_restore`, `restored_from`) under the document's collab
 * lock, which no property of the restored version describes. It counts
 * toward the `versions` minute like FileVersion/set.
 */
final class FileVersionRestoreMethod implements JmapMethodInterface
{
    public function __construct(
        private readonly FileVersionJmap $versions,
        private readonly VersionAccess $access,
        private readonly VersionHistory $history,
    ) {}

    public static function name(): string
    {
        return 'FileVersion/restore';
    }

    public static function capability(): string
    {
        return JmapCapabilities::VERSIONS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $versionId = FileVersionJmap::versionIdArg($args);
        $oldState = $this->versions->state($username);
        $principal = $this->versions->principal($username);
        $result = $this->versions->run(function () use ($versionId, $principal, $username): array {
            VersionRateLimiters::hit(VersionRateLimiters::VERSIONS, $username);
            [$version, $node] = $this->access->versionFor($versionId, $principal);

            return $this->history->restore($version, $node, $principal['username']);
        });

        return [
            'accountId' => $username,
            'oldState' => $oldState,
            'newState' => $this->versions->state($username),
            'restored' => $this->versions->record($result['restored']),
            'beforeRestoreVersionId' => $result['beforeRestoreVersionId'],
        ];
    }
}
