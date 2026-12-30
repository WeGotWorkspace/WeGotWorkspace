<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\Admin\AdminBackups;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;

final class AdminBackupsPushSource extends AbstractPushSource
{
    public function __construct(private readonly AdminBackups $backups) {}

    public function name(): string
    {
        return 'adminbackups';
    }

    public function types(): array
    {
        return ['AdminBackup'];
    }

    public function capability(): string
    {
        return JmapCapabilities::ADMIN;
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same($this->backups->state());
    }

    public function stateSource(): string
    {
        return 'a digest of the top-level entries of the backup directory: names, mtimes and sizes, the same state as `AdminBackup/get`; admins only';
    }

    public function note(): string
    {
        return 'WGW type for the update backups (#3231); the Backups pane reads the list again.';
    }
}
