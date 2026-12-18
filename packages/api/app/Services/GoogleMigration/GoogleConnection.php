<?php

declare(strict_types=1);

namespace App\Services\GoogleMigration;

use App\Models\AppSetting;
use App\Services\GoogleMigration\Client\GoogleHttp;
use App\Services\GoogleMigration\Client\GoogleServiceAccountKey;
use App\Services\GoogleMigration\Client\GoogleTokenSource;
use App\Services\GoogleMigration\Google\GoogleWorkspaceReader;
use App\Support\DataDirSecretBox;

/**
 * The connected Google Workspace (#2930, decision B: self-host uploads its own key). The key
 * is stored encrypted at rest and never returned; only its client id and service-account
 * email are shown, because the admin pastes the client id into Google's delegation entry.
 */
final class GoogleConnection
{
    private const KEY = 'google_migration_key';

    private const ADMIN = 'google_migration_admin';

    private const LABEL = 'google-migration|service-account-key';

    private ?GoogleWorkspaceReader $reader = null;

    public function __construct(private readonly DataDirSecretBox $box) {}

    /** The operator's server-held key on the hosted service; null on self-host. */
    private function hostedKey(): ?GoogleServiceAccountKey
    {
        $json = trim((string) config('wgw.google_migration.service_account_key', ''));

        if ($json === '') {
            return null;
        }
        try {
            return GoogleServiceAccountKey::fromJson($json);
        } catch (\InvalidArgumentException $e) {
            throw new \RuntimeException('WGW_GOOGLE_MIGRATION_SERVICE_ACCOUNT_KEY is set but is not a valid service-account key: '.$e->getMessage(), 0, $e);
        }
    }

    public function isHosted(): bool
    {
        return $this->hostedKey() !== null;
    }

    public function save(#[\SensitiveParameter] ?string $keyJson, string $adminEmail): GoogleServiceAccountKey
    {
        $hosted = $this->hostedKey();
        if ($hosted !== null) {
            AppSetting::setValue(self::ADMIN, strtolower(trim($adminEmail)));
            $this->reader = null;

            return $hosted;
        }
        $key = GoogleServiceAccountKey::fromJson((string) $keyJson);
        AppSetting::setValue(self::KEY, $this->box->encrypt($key->toJson(), self::LABEL));
        AppSetting::setValue(self::ADMIN, strtolower(trim($adminEmail)));
        $this->reader = null;

        return $key;
    }

    public function forget(): void
    {
        AppSetting::query()->whereIn('name', [self::KEY, self::ADMIN])->delete();
        $this->reader = null;
    }

    public function key(): ?GoogleServiceAccountKey
    {
        $hosted = $this->hostedKey();
        if ($hosted !== null) {
            return $hosted;
        }
        $blob = AppSetting::getValue(self::KEY);
        if (! is_string($blob) || $blob === '') {
            return null;
        }
        $json = $this->box->decrypt($blob, self::LABEL);

        if ($json === '') {
            return null;
        }
        try {
            return GoogleServiceAccountKey::fromJson($json);
        } catch (\InvalidArgumentException $e) {
            throw new \RuntimeException('WGW_GOOGLE_MIGRATION_SERVICE_ACCOUNT_KEY is set but is not a valid service-account key: '.$e->getMessage(), 0, $e);
        }
    }

    public function adminEmail(): string
    {
        $value = AppSetting::getValue(self::ADMIN);

        return is_string($value) ? $value : '';
    }

    public function domain(): string
    {
        $email = $this->adminEmail();

        return str_contains($email, '@') ? substr($email, strpos($email, '@') + 1) : '';
    }

    public function reader(): GoogleWorkspaceReader
    {
        if ($this->reader === null) {
            $key = $this->key() ?? throw new \RuntimeException('No Google Workspace is connected.');
            $this->reader = new GoogleWorkspaceReader(new GoogleHttp(new GoogleTokenSource($key)));
        }

        return $this->reader;
    }

    /**
     * @return array{connected: bool, hosted: bool, clientId: string, serviceAccount: string, adminEmail: string}
     */
    public function summary(): array
    {
        $key = $this->key();

        return [
            'connected' => $key !== null && (! $this->isHosted() || $this->adminEmail() !== ''),
            'hosted' => $this->isHosted(),
            'clientId' => $key !== null ? $key->clientId : '',
            'serviceAccount' => $key !== null ? $key->clientEmail : '',
            'adminEmail' => $this->adminEmail(),
        ];
    }
}
