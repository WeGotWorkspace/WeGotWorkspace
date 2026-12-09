<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Contracts\Encryption\DecryptException;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Crypt;

/**
 * The host's record of one trusted home workspace (Epic #2569). Only an `approved` partner is
 * ever used for sign-in. Written by `App\Services\Federation\Host\PartnerService`.
 *
 * @property int $id
 * @property string $address Origin of the workspace: https://host[:port]
 * @property string|null $live_address Same as address until the partner is removed
 * @property string $issuer
 * @property string $status
 * @property string $registration
 * @property string|null $client_id
 * @property string|null $client_secret_encrypted
 * @property string $discovery JSON of the validated discovery subset
 * @property string $created_by
 * @property string|null $approved_by
 * @property Carbon|null $created_at
 * @property Carbon|null $updated_at
 * @property Carbon|null $approved_at
 * @property Carbon|null $suspended_at
 * @property Carbon|null $removed_at
 */
final class Partner extends Model
{
    use UsesWgwConnection;

    public const PENDING = 'pending';

    public const APPROVED = 'approved';

    public const SUSPENDED = 'suspended';

    public const REMOVED = 'removed';

    public const REGISTRATION_METADATA = 'metadata_document';

    public const REGISTRATION_MANUAL = 'manual';

    protected $table = 'partners';

    /** @var list<string> */
    protected $fillable = [
        'address',
        'live_address',
        'issuer',
        'status',
        'registration',
        'client_id',
        'client_secret_encrypted',
        'discovery',
        'created_by',
        'approved_by',
        'approved_at',
        'suspended_at',
        'removed_at',
    ];

    /** @var list<string> */
    protected $hidden = ['client_secret_encrypted'];

    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return [
            'approved_at' => 'datetime',
            'suspended_at' => 'datetime',
            'removed_at' => 'datetime',
        ];
    }

    public function isApproved(): bool
    {
        return $this->status === self::APPROVED;
    }

    /** The host part of the address, as shown in a home address: `anna@work.example`. */
    public function displayHost(): string
    {
        return (string) preg_replace('#^https?://#', '', $this->address);
    }

    /** @return array<string, mixed> */
    public function discoveryDocument(): array
    {
        $decoded = json_decode($this->discovery, true);

        return is_array($decoded) ? $decoded : [];
    }

    public function setClientSecret(?string $secret): void
    {
        $this->client_secret_encrypted = $secret === null || $secret === '' ? null : Crypt::encryptString($secret);
    }

    /** Null when there is none or it cannot be decrypted (a rotated APP_KEY must not fail a list). */
    public function clientSecret(): ?string
    {
        $cipher = $this->client_secret_encrypted;
        if ($cipher === null || $cipher === '') {
            return null;
        }
        try {
            return Crypt::decryptString($cipher);
        } catch (DecryptException) {
            return null;
        }
    }
}
