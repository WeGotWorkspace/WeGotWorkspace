<?php

declare(strict_types=1);

namespace App\Services\Mcp;

use App\Services\Settings\SettingKeys;
use App\Support\WgwSettings;
use Laravel\Passport\Passport;

/**
 * Instance switch for AI assistants (`SettingKeys::MCP_ENABLED`, default off).
 *
 * This AppSetting is the only switch and an env var must not override it.
 */
final class McpEnabled
{
    public function isOn(): bool
    {
        return (bool) (WgwSettings::stored()[SettingKeys::MCP_ENABLED] ?? false);
    }

    public function revokeAllGrants(): void
    {
        Passport::token()->newQuery()->where('revoked', false)->update(['revoked' => true]);
        Passport::refreshToken()->newQuery()->where('revoked', false)->update(['revoked' => true]);
        Passport::authCode()->newQuery()->where('revoked', false)->update(['revoked' => true]);
    }
}
