<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Carbon;

/**
 * An admin's invitation for one person at one partner (Epic #2569). Only the sha256 of the token
 * is stored. The person is matched by `home_username` plus the token, never by email.
 *
 * @property int $id
 * @property int $partner_id
 * @property string $home_username Lower case, at the partner
 * @property string|null $pending_username Same as home_username while open, NULL afterwards
 * @property string $team_slugs JSON list of Team slugs
 * @property string $token_hash
 * @property string $state
 * @property string $created_by
 * @property Carbon|null $created_at
 * @property Carbon $expires_at
 * @property Carbon|null $accepted_at
 * @property Carbon|null $revoked_at
 */
final class FederationInvite extends Model
{
    use UsesWgwConnection;

    public const PENDING = 'pending';

    public const ACCEPTED = 'accepted';

    public const REVOKED = 'revoked';

    /** An invitation link works for this many days. */
    public const LIFETIME_DAYS = 14;

    protected $table = 'federation_invites';

    public $timestamps = false;

    /** @var list<string> */
    protected $fillable = [
        'partner_id',
        'home_username',
        'pending_username',
        'team_slugs',
        'token_hash',
        'state',
        'created_by',
        'created_at',
        'expires_at',
        'accepted_at',
        'revoked_at',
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
            'accepted_at' => 'datetime',
            'revoked_at' => 'datetime',
        ];
    }

    /** @return list<string> */
    public function teams(): array
    {
        $decoded = json_decode($this->team_slugs, true);

        return is_array($decoded) ? array_values(array_filter($decoded, 'is_string')) : [];
    }

    public function isOpen(): bool
    {
        return $this->state === self::PENDING && $this->expires_at->isFuture();
    }
}
