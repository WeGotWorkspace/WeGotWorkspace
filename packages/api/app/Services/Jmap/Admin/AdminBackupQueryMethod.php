<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\HandlesQueryArguments;
use App\Services\Jmap\Methods\JmapMethodInterface;

/**
 * AdminBackup/query (urn:wgw:jmap:admin, #3231): the backup ids in the updater's order, one
 * page at a time (`position`, `limit`, `total`). No filter, no sort.
 */
final class AdminBackupQueryMethod implements JmapMethodInterface
{
    use HandlesQueryArguments;

    public function __construct(
        private readonly AdminAccess $access,
        private readonly AdminBackups $backups,
    ) {}

    public static function name(): string
    {
        return 'AdminBackup/query';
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
        $this->queryFilter($args, []);
        $this->rejectQuerySort($args);
        [$position, $limit] = $this->queryWindowArguments($args);
        $all = $this->backups->all();

        return $this->queryResponse($username, AdminStates::digest($all), array_column($all, 'id'), $position, $limit);
    }
}
