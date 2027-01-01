<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

/** AdminStorage/changes (urn:wgw:jmap:admin, #3231). */
final class AdminStorageChangesMethod extends AdminSingletonChangesMethod
{
    public function __construct(AdminAccess $access, AdminStorageSource $source)
    {
        parent::__construct($access, $source);
    }

    public static function name(): string
    {
        return 'AdminStorage/changes';
    }
}
