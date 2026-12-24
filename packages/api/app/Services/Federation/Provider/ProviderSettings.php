<?php

declare(strict_types=1);

namespace App\Services\Federation\Provider;

use App\Models\AppSetting;
use App\Services\Settings\SettingKeys;
use App\Support\PublicAppUrl;

/**
 * Admin switch, allowed host origins, the pairwise-subject secret and the
 * workspace origin that is the `iss` of every id-token (Epic #2569, Q1).
 */
final class ProviderSettings
{
    public const MAX_ALLOWED_ORIGINS = 100;

    public function isEnabled(): bool
    {
        return AppSetting::getValue(SettingKeys::FEDERATION_PROVIDER_ENABLED, false) === true;
    }

    public function setEnabled(bool $enabled): void
    {
        AppSetting::setValue(SettingKeys::FEDERATION_PROVIDER_ENABLED, $enabled);
    }

    /**
     * @return list<string>
     */
    public function allowedOrigins(): array
    {
        $raw = AppSetting::getValue(SettingKeys::FEDERATION_ALLOWED_ORIGINS, []);
        $out = [];
        foreach (is_array($raw) ? $raw : [] as $item) {
            $origin = is_string($item) ? OriginNormalizer::normalize($item, OriginNormalizer::loopbackHttpAllowed()) : null;
            if ($origin !== null) {
                $out[] = $origin;
            }
        }

        return array_values(array_unique($out));
    }

    /**
     * @param  list<string>  $origins  Already normalized.
     */
    public function setAllowedOrigins(array $origins): void
    {
        AppSetting::setValue(SettingKeys::FEDERATION_ALLOWED_ORIGINS, array_values(array_unique($origins)));
    }

    /** An empty list allows no fetch. */
    public function isOriginAllowed(string $origin): bool
    {
        return in_array($origin, $this->allowedOrigins(), true);
    }

    /**
     * `iss` of the discovery document and of every id-token: the workspace origin.
     *
     * @return non-empty-string
     */
    public function issuer(): string
    {
        $parts = parse_url(PublicAppUrl::to('/'));
        $scheme = is_array($parts) ? (string) ($parts['scheme'] ?? 'https') : 'https';
        $host = is_array($parts) ? (string) ($parts['host'] ?? '') : '';
        $host = $host === '' ? 'localhost' : $host;
        $port = is_array($parts) && isset($parts['port']) ? ':'.$parts['port'] : '';

        return strtolower($scheme.'://'.$host).$port;
    }

    /**
     * Generated once. Two first requests may both generate one: the insert is
     * ignored for the loser, which then reads the winner's value.
     */
    public function secret(): string
    {
        $existing = AppSetting::getValue(SettingKeys::FEDERATION_SECRET);
        if (is_string($existing) && strlen($existing) >= 32) {
            return $existing;
        }
        AppSetting::query()->getConnection()->table('app_settings')->insertOrIgnore([
            'name' => SettingKeys::FEDERATION_SECRET,
            'value' => rtrim(strtr(base64_encode(random_bytes(48)), '+/', '-_'), '='),
        ]);
        $stored = AppSetting::getValue(SettingKeys::FEDERATION_SECRET);
        if (! is_string($stored) || strlen($stored) < 32) {
            throw new \RuntimeException('Federation secret could not be stored.');
        }

        return $stored;
    }
}
