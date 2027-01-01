<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\JmapMethodInterface;

/**
 * AdminBackup/queryChanges (urn:wgw:jmap:admin, #3231): `cannotCalculateChanges` for any
 * older query state, as /query says (`canCalculateChanges: false`); the same state has no
 * changes.
 */
final class AdminBackupQueryChangesMethod implements JmapMethodInterface
{
    public function __construct(
        private readonly AdminAccess $access,
        private readonly AdminBackups $backups,
    ) {}

    public static function name(): string
    {
        return 'AdminBackup/queryChanges';
    }

    public static function capability(): string
    {
        return JmapCapabilities::ADMIN;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $this->access->assert($username);
        $since = $args['sinceQueryState'] ?? null;
        if (! is_string($since)) {
            throw new JmapMethodException('invalidArguments', 'sinceQueryState is required.');
        }
        $current = $this->backups->state();
        if ($since !== $current) {
            throw new JmapMethodException('cannotCalculateChanges', 'Query the backup list again.');
        }

        return [
            'accountId' => $username,
            'oldQueryState' => $since,
            'newQueryState' => $current,
            'removed' => [],
            'added' => [],
            'total' => count($this->backups->all()),
        ];
    }
}
