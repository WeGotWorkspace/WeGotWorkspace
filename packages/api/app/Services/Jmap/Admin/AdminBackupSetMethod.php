<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ValidatesSetArguments;
use App\Services\Jmap\Methods\JmapMethodInterface;
use App\Services\Update\UpdateStateService;

/**
 * AdminBackup/set (urn:wgw:jmap:admin, #3231): destroy deletes a backup, as
 * `DELETE /admin/backups/{name}` did. Backups are made by the updater, so create and update
 * are refused (`forbidden`).
 */
final class AdminBackupSetMethod implements JmapMethodInterface
{
    use ValidatesSetArguments;

    public function __construct(
        private readonly AdminAccess $access,
        private readonly AdminBackups $backups,
        private readonly UpdateStateService $updates,
    ) {}

    public static function name(): string
    {
        return 'AdminBackup/set';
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
        $oldState = $this->backups->state();
        $this->guardIfInState($args, $oldState);
        [$create, $update, $destroy] = $this->setOperations($args);
        $readOnly = ['type' => 'forbidden', 'description' => 'Backups are made by the updater; they can only be deleted.'];

        $notCreated = array_map(static fn (): array => $readOnly, $create);
        $notUpdated = array_map(static fn (): array => $readOnly, $update);
        $known = array_column($this->backups->all(), 'id', 'id');
        $destroyed = [];
        $notDestroyed = [];
        foreach ($destroy as $id) {
            $id = is_scalar($id) ? (string) $id : '';
            if (! isset($known[$id])) {
                $notDestroyed[$id] = AdminSetErrors::notFound();

                continue;
            }
            try {
                $this->updates->deleteBackup($id);
                $destroyed[] = $id;
            } catch (\InvalidArgumentException $e) {
                $notDestroyed[$id] = AdminSetErrors::invalid($e->getMessage());
            }
        }

        return [
            'accountId' => $username,
            'oldState' => $oldState,
            'newState' => $destroyed === [] ? $oldState : $this->backups->state(),
            'created' => (object) [],
            'updated' => (object) [],
            'destroyed' => $destroyed,
            'notCreated' => (object) $notCreated,
            'notUpdated' => (object) $notUpdated,
            'notDestroyed' => (object) $notDestroyed,
        ];
    }
}
