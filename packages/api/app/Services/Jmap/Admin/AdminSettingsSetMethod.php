<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Exceptions\ApiHttpException;
use App\Services\Admin\AdminSettingsService;
use App\Services\Admin\AppUrlSettingService;
use App\Services\Update\UpdateChannelSettingService;

/**
 * AdminSettings/set (urn:wgw:jmap:admin, #3231): updates `singleton`. Replaces
 * `PUT /admin/settings`, `PUT /admin/settings/app-url` and `PUT /admin/updates/channel`.
 *
 * Writable: `values` (write-only: a map of setting key to new value, keys not named stay as
 * they are), the write-only flags `clearSmtpPassword` and `clearTurnSecret`, `appUrl` and
 * `updateChannel`. They are applied in that order.
 */
final class AdminSettingsSetMethod extends AdminSingletonSetMethod
{
    public function __construct(
        AdminAccess $access,
        AdminSettingsSource $source,
        private readonly AdminSettingsService $settings,
        private readonly AppUrlSettingService $appUrl,
        private readonly UpdateChannelSettingService $channels,
    ) {
        parent::__construct($access, $source);
    }

    public static function name(): string
    {
        return 'AdminSettings/set';
    }

    protected function writable(): array
    {
        return ['values', 'clearSmtpPassword', 'clearTurnSecret', 'appUrl', 'updateChannel'];
    }

    protected function apply(string $username, array $patch): void
    {
        $values = $patch['values'] ?? null;
        if ($values !== null && (! is_array($values) || ($values !== [] && array_is_list($values)))) {
            throw new ApiHttpException(400, 'values must be an object of setting keys.', 'bad_request', invalidProperties: ['values']);
        }
        foreach (['clearSmtpPassword', 'clearTurnSecret'] as $flag) {
            if (array_key_exists($flag, $patch) && ! is_bool($patch[$flag])) {
                throw new ApiHttpException(400, $flag.' must be a boolean.', 'bad_request', invalidProperties: [$flag]);
            }
        }
        foreach (['appUrl', 'updateChannel'] as $text) {
            if (array_key_exists($text, $patch) && ! is_string($patch[$text])) {
                throw new ApiHttpException(400, $text.' must be a string.', 'bad_request', invalidProperties: [$text]);
            }
        }

        if ($values !== null || ($patch['clearSmtpPassword'] ?? false) === true || ($patch['clearTurnSecret'] ?? false) === true) {
            $this->settings->save(
                is_array($values) ? $values : [],
                ($patch['clearSmtpPassword'] ?? false) === true,
                ($patch['clearTurnSecret'] ?? false) === true,
            );
        }
        if (isset($patch['appUrl'])) {
            $this->appUrl->save(trim((string) $patch['appUrl']));
        }
        if (isset($patch['updateChannel'])) {
            $this->channels->save((string) $patch['updateChannel']);
        }
    }
}
