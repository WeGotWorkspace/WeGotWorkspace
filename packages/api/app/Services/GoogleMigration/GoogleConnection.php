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

    public function save(#[\SensitiveParameter] string $keyJson, string $adminEmail): GoogleServiceAccountKey
    {
        $key = GoogleServiceAccountKey::fromJson($keyJson);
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
        $blob = AppSetting::getValue(self::KEY);
        if (! is_string($blob) || $blob === '') {
            return null;
        }
        $json = $this->box->decrypt($blob, self::LABEL);

        return $json === '' ? null : GoogleServiceAccountKey::fromJson($json);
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
     * @return array{connected: bool, clientId: string, serviceAccount: string, adminEmail: string}
     */
    public function summary(): array
    {
        $key = $this->key();

        return [
            'connected' => $key !== null,
            'clientId' => $key !== null ? $key->clientId : '',
            'serviceAccount' => $key !== null ? $key->clientEmail : '',
            'adminEmail' => $this->adminEmail(),
        ];
    }
}
