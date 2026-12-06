<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Contracts\Encryption\DecryptException;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Crypt;

/**
 * One person at one partner, keyed by `(partner_id, subject)` (Epic #2569). Points at the local
 * `users` row (origin `federated`) by its generated username. Never matched by email or name.
 *
 * `invited` is listed for the admin from open invitations; a row is created when the invitation
 * is accepted, so a stored row starts `active`.
 *
 * @property int $id
 * @property int $partner_id
 * @property string $subject
 * @property string $username
 * @property string $state
 * @property string $home_address Display only, never queried for sign-in
 * @property string|null $home_sid
 * @property string|null $home_refresh_token
 * @property Carbon|null $home_checked_at
 * @property Carbon|null $home_check_attempted_at
 * @property string|null $amr
 * @property Carbon|null $auth_time
 * @property int|null $invite_id
 * @property Carbon|null $created_at
 * @property Carbon|null $updated_at
 * @property Carbon|null $last_sign_in_at
 */
final class FederatedIdentity extends Model
{
    use UsesWgwConnection;

    public const INVITED = 'invited';

    public const ACTIVE = 'active';

    public const SUSPENDED = 'suspended';

    public const ENDED = 'ended';

    public const BLOCKED = 'blocked';

    /** The longest `sub` the host stores, in bytes. */
    public const MAX_SUBJECT_BYTES = 255;

    /** `username@host`: 63 + 1 + 255 would not fit; the column holds the longest allowed. */
    public const MAX_HOME_ADDRESS_BYTES = 320;

    protected $table = 'federated_identities';

    /** @var list<string> */
    protected $fillable = [
        'partner_id',
        'subject',
        'username',
        'state',
        'home_address',
        'home_sid',
        'home_checked_at',
        'home_check_attempted_at',
        'amr',
        'auth_time',
        'invite_id',
        'last_sign_in_at',
    ];

    /** @var list<string> */
    protected $hidden = ['home_refresh_token'];

    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return [
            'home_checked_at' => 'datetime',
            'home_check_attempted_at' => 'datetime',
            'auth_time' => 'datetime',
            'last_sign_in_at' => 'datetime',
        ];
    }

    public function isActive(): bool
    {
        return $this->state === self::ACTIVE;
    }

    public function setHomeRefreshToken(?string $token): void
    {
        $this->home_refresh_token = $token === null || $token === '' ? null : Crypt::encryptString($token);
    }

    /** Null when there is none or it cannot be decrypted. */
    public function homeRefreshToken(): ?string
    {
        $cipher = $this->home_refresh_token;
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
