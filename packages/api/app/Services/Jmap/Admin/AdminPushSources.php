<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Jmap\Push\Sources\AdminBackupsPushSource;
use App\Services\Jmap\Push\Sources\AdminJobsPushSource;
use App\Services\Jmap\Push\Sources\AdminSecurityPolicyPushSource;
use App\Services\Jmap\Push\Sources\AdminSettingsPushSource;

/**
 * The urn:wgw:jmap:admin push sources, spread into `WgwServiceProvider::PUSH_SOURCES`.
 * Each admin area adds its own block here.
 */
final class AdminPushSources
{
    public const SOURCES = [
        // Instance settings, security policy, jobs and backups (#3231).
        AdminSettingsPushSource::class,
        AdminSecurityPolicyPushSource::class,
        AdminJobsPushSource::class,
        AdminBackupsPushSource::class,
    ];
}
