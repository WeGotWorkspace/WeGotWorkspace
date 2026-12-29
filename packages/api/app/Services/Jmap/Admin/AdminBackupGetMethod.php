<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\HandlesGetArguments;
use App\Services\Jmap\Methods\JmapMethodInterface;

/**
 * AdminBackup/get (urn:wgw:jmap:admin, #3231): the updater's backups, id = file name, with
 * size, versions, format, `downloadable` and the `blobId` a download ticket takes. Replaces
 * the `backups` list of `GET /admin/updates/state` and `GET /admin/backups/{name}`.
 */
final class AdminBackupGetMethod implements JmapMethodInterface
{
    use HandlesGetArguments;

    public function __construct(
        private readonly AdminAccess $access,
        private readonly AdminBackups $backups,
    ) {}

    public static function name(): string
    {
        return 'AdminBackup/get';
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
        $ids = $this->requestedIds($args);
        $all = $this->backups->all();
        $byId = array_column($all, null, 'id');

        $list = $all;
        $notFound = [];
        if ($ids === null) {
            $this->guardGetAllBound($all);
        } else {
            $list = [];
            foreach ($ids as $id) {
                if (isset($byId[$id])) {
                    $list[] = $byId[$id];
                } else {
                    $notFound[] = $id;
                }
            }
        }

        return [
            'accountId' => $username,
            'state' => AdminStates::digest($all),
            'list' => $this->projectProperties($list, $args),
            'notFound' => $notFound,
        ];
    }
}
