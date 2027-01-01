<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\ValidatesChangesArguments;
use App\Services\Jmap\Methods\JmapMethodInterface;

/**
 * AdminBackup/changes (urn:wgw:jmap:admin, #3231). The state is a digest of the list, which
 * says that it moved but not how: an older state is `cannotCalculateChanges`, and the client
 * reads the list again (a handful of files at most).
 */
final class AdminBackupChangesMethod implements JmapMethodInterface
{
    use ValidatesChangesArguments;

    public function __construct(
        private readonly AdminAccess $access,
        private readonly AdminBackups $backups,
    ) {}

    public static function name(): string
    {
        return 'AdminBackup/changes';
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
        $since = $this->sinceState($args);
        $current = $this->backups->state();
        if ($since !== $current) {
            throw new JmapMethodException('cannotCalculateChanges', 'Read the backup list again.');
        }

        return [
            'accountId' => $username,
            'oldState' => $since,
            'newState' => $current,
            'hasMoreChanges' => false,
            'created' => [],
            'updated' => [],
            'destroyed' => [],
        ];
    }
}
