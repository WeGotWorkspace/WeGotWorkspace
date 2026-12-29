<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

/**
 * AdminStorage/get (urn:wgw:jmap:admin, #3231): Drive storage by kind, read from the FileNode
 * index, as one read-only object `singleton`. Replaces `GET /admin/storage`. It has no push
 * type and no /set: every file write would move it, so the Storage page reads it when shown.
 */
final class AdminStorageGetMethod extends AdminSingletonGetMethod
{
    public function __construct(AdminAccess $access, AdminStorageSource $source)
    {
        parent::__construct($access, $source);
    }

    public static function name(): string
    {
        return 'AdminStorage/get';
    }
}
