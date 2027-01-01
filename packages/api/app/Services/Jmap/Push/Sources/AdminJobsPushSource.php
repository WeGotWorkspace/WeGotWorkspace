<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\Admin\AdminJobs;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;

final class AdminJobsPushSource extends AbstractPushSource
{
    public function __construct(private readonly AdminJobs $jobs) {}

    public function name(): string
    {
        return 'adminjobs';
    }

    public function types(): array
    {
        return ['AdminJob'];
    }

    public function capability(): string
    {
        return JmapCapabilities::ADMIN;
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same($this->jobs->state());
    }

    public function stateSource(): string
    {
        return 'one digest per job over the update and search-reindex state files (progress, last check and result, log), the same read as `AdminJob/get`; admins only';
    }

    public function note(): string
    {
        return 'WGW type for the update and search-reindex jobs (#3231); the admin page reads the job again, so update progress needs no poll while push is healthy.';
    }
}
