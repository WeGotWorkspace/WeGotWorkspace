<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

/** AdminSettings/changes (urn:wgw:jmap:admin, #3231). */
final class AdminSettingsChangesMethod extends AdminSingletonChangesMethod
{
    public function __construct(AdminAccess $access, AdminSettingsSource $source)
    {
        parent::__construct($access, $source);
    }

    public static function name(): string
    {
        return 'AdminSettings/changes';
    }
}
