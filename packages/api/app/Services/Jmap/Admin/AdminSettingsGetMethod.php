<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

/**
 * AdminSettings/get (urn:wgw:jmap:admin, #3231): the instance settings the admin page edits
 * (mail delivery, Meet, apps, WebDAV, MCP, public address, update channel) and the security
 * warnings, as one object `singleton`. Replaces the settings part of `GET /admin/state`.
 */
final class AdminSettingsGetMethod extends AdminSingletonGetMethod
{
    public function __construct(AdminAccess $access, AdminSettingsSource $source)
    {
        parent::__construct($access, $source);
    }

    public static function name(): string
    {
        return 'AdminSettings/get';
    }
}
