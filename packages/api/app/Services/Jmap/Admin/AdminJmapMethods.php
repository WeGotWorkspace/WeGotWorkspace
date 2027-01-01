<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Jmap\JmapMethodDispatcher;

/**
 * The urn:wgw:jmap:admin methods, spread into {@see JmapMethodDispatcher::METHODS}.
 * Each admin area adds its own block here.
 */
final class AdminJmapMethods
{
    public const METHODS = [
        // Instance settings, security policy, storage, jobs, backups, test mail (#3231).
        AdminSettingsGetMethod::class,
        AdminSettingsChangesMethod::class,
        AdminSettingsSetMethod::class,
        AdminSecurityPolicyGetMethod::class,
        AdminSecurityPolicyChangesMethod::class,
        AdminSecurityPolicySetMethod::class,
        AdminSecurityPolicyImpactMethod::class,
        AdminStorageGetMethod::class,
        AdminStorageChangesMethod::class,
        AdminJobGetMethod::class,
        AdminJobChangesMethod::class,
        AdminJobSetMethod::class,
        AdminBackupGetMethod::class,
        AdminBackupChangesMethod::class,
        AdminBackupQueryMethod::class,
        AdminBackupQueryChangesMethod::class,
        AdminBackupSetMethod::class,
        AdminMailDeliveryTestMethod::class,
    ];
}
