<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;
use App\Http\RateLimiting\VersionRateLimiters;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Versions\FileVersionJmap;
use App\Services\Versions\CheckpointBatch;
use App\Services\Versions\VersionAccess;
use App\Services\Versions\VersionCheckpoints;
use App\Services\Versions\VersionLimits;

/**
 * FileVersion/importCheckpoints (#3225, WGW method): the offline checkpoint
 * upload (Epic #2399, spec § Offline). The arguments are the old
 * `POST files/versions/checkpoints` body plus `accountId`: `nodeId`,
 * `baseVersionId`, `baseSha256`, `mergedInto` and `checkpoints`. The answer
 * is `{versionIds, newState}`, the stored version of each checkpoint in
 * order; a retried checkpoint id returns the version it already has.
 *
 * The rules are the REST ones: the batch (without `accountId`) is at most
 * `CHECKPOINT_MAX_BODY_BYTES` as JSON, else `tooLarge` (413
 * `payload_too_large`); a moved base is `conflict` with `code` `base_missing`
 * or `base_changed` and the current `headVersionId`; checkpoint uploads have
 * their own per-principal minute ({@see VersionRateLimiters::CHECKPOINTS}).
 */
final class FileVersionImportCheckpointsMethod implements JmapMethodInterface
{
    public function __construct(
        private readonly FileVersionJmap $versions,
        private readonly VersionAccess $access,
        private readonly VersionCheckpoints $checkpoints,
    ) {}

    public static function name(): string
    {
        return 'FileVersion/importCheckpoints';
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
        unset($args['accountId']);
        $principal = $this->versions->principal($username);
        $ids = $this->versions->run(function () use ($args, $principal, $username): array {
            VersionRateLimiters::hit(VersionRateLimiters::CHECKPOINTS, $username);
            $json = json_encode($args, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
            if (! is_string($json) || strlen($json) > VersionLimits::CHECKPOINT_MAX_BODY_BYTES) {
                throw new ApiHttpException(413, 'The checkpoint upload is larger than '.VersionLimits::CHECKPOINT_MAX_BODY_BYTES.' bytes. Send smaller batches.', 'payload_too_large');
            }
            $batch = CheckpointBatch::parse($json);
            $node = $this->access->nodeFor($batch->nodeId, $principal);

            return $this->checkpoints->upload($node, $principal['username'], $batch);
        });

        return [
            'accountId' => $username,
            'versionIds' => $ids,
            'newState' => $this->versions->state($username),
        ];
    }
}
