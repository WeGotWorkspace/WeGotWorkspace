<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Carbon;

/**
 * An invited external guest (Epic #2840): the email behind one `gst-` user. The address lives
 * here and never in `principals.email`, so a guest takes no local email slot.
 *
 * @property int $id
 * @property string $username The `gst-` user
 * @property string $email_normalized Trimmed, lower case; unique
 * @property string $display_name At most 64 characters, chosen by the guest
 * @property string $invited_by Username of the member whose invitation created the identity
 * @property string $state `active` or `blocked`
 * @property Carbon|null $created_at
 * @property Carbon|null $last_sign_in_at
 * @property string|null $last_sign_in_ip_hash HMAC-SHA256 (app key) of the address of the last completed sign-in
 */
final class GuestIdentity extends Model
{
    use UsesWgwConnection;

    public const ACTIVE = 'active';

    public const BLOCKED = 'blocked';

    protected $table = 'guest_identities';

    public $timestamps = false;

    /** @var list<string> */
    protected $fillable = [
        'username',
        'email_normalized',
        'display_name',
        'invited_by',
        'state',
        'created_at',
        'last_sign_in_at',
        'last_sign_in_ip_hash',
    ];

    /** @var list<string> */
    protected $hidden = ['last_sign_in_ip_hash'];

    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return [
            'created_at' => 'datetime',
            'last_sign_in_at' => 'datetime',
        ];
    }

    public function isActive(): bool
    {
        return $this->state === self::ACTIVE;
    }
}
