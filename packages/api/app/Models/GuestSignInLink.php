<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Carbon;

/**
 * A sign-in link sent to an invited guest (Epic #2840). Only the sha256 of the 256-bit token
 * is stored. It works once, for 15 minutes.
 *
 * @property int $id
 * @property string $token_hash
 * @property string $username
 * @property Carbon|null $created_at
 * @property Carbon $expires_at
 * @property Carbon|null $used_at
 */
final class GuestSignInLink extends Model
{
    use UsesWgwConnection;

    protected $table = 'guest_sign_in_links';

    public $timestamps = false;

    /** @var list<string> */
    protected $fillable = [
        'token_hash',
        'username',
        'created_at',
        'expires_at',
        'used_at',
    ];

    /** @var list<string> */
    protected $hidden = ['token_hash'];

    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return [
            'created_at' => 'datetime',
            'expires_at' => 'datetime',
            'used_at' => 'datetime',
        ];
    }
}
