<?php

declare(strict_types=1);

namespace App\Models;

use App\Auth\SabreUserProvider;
use App\Models\Concerns\UsesWgwConnection;
use App\Services\Auth\SabreCredentialValidator;
use Database\Factories\UserFactory;
use Illuminate\Contracts\Auth\Authenticatable as AuthenticatableContract;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Carbon;
use Laravel\Passport\Contracts\OAuthenticatable;
use Laravel\Passport\HasApiTokens;

/**
 * SabreDAV HTTP Basic user ({@code users} table).
 *
 * Implements {@see AuthenticatableContract} so Passport/MCP can resolve
 * the same principal as Sabre digest auth. Password verification stays in
 * {@see SabreUserProvider} via {@see SabreCredentialValidator}.
 *
 * Tables created through `$this->wgw()` in `database/migrations/wgw` are
 * invisible to Larastan, which only reads `Schema::create` / `Schema::table`.
 * Declare every column here. Add a `@property` in the same change that adds
 * a column.
 *
 * @property int $id
 * @property string $username
 * @property string $digesta1
 * @property string $digest
 * @property bool $enabled
 * @property bool $is_admin
 * @property string|null $federation_uid
 * @property int $ui_session_epoch
 * @property int $access_token_epoch
 * @property string $origin `local`, `federated` for a person who signs in from another workspace, or `guest` for an invited external guest
 * @property int $mfa_setup_skips times the person skipped the required two-factor setup (#3049)
 * @property Carbon|string|null $mfa_setup_skipped_at
 */
final class User extends Model implements AuthenticatableContract, OAuthenticatable
{
    use HasApiTokens;

    /** @use HasFactory<UserFactory> */
    use HasFactory;

    use UsesWgwConnection;

    public const ORIGIN_LOCAL = 'local';

    public const ORIGIN_FEDERATED = 'federated';

    /** An invited external guest (Epic #2840): a `gst-` user who signs in with an email link. */
    public const ORIGIN_GUEST = 'guest';

    protected $table = 'users';

    public $timestamps = false;

    /** @var list<string> */
    protected $fillable = [
        'username',
        'digest',
        'digesta1',
        'enabled',
        'is_admin',
        'origin',
    ];

    /** @var list<string> */
    protected $hidden = [
        'digest',
        'digesta1',
    ];

    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return [
            'enabled' => 'boolean',
            'is_admin' => 'boolean',
            'ui_session_epoch' => 'integer',
            'access_token_epoch' => 'integer',
        ];
    }

    /** A person from another workspace (Epic #2569): no local password, no local email slot. */
    public function isFederated(): bool
    {
        return $this->origin === self::ORIGIN_FEDERATED;
    }

    /** An invited external guest (Epic #2840): no password, no DAV, no local email slot. */
    public function isGuest(): bool
    {
        return $this->origin === self::ORIGIN_GUEST;
    }

    /**
     * True only for a local account. Federated people and guests have no password, app password
     * or DAV sign-in here, whatever the row stores.
     */
    public function hasLocalCredentials(): bool
    {
        return ($this->origin ?? self::ORIGIN_LOCAL) === self::ORIGIN_LOCAL;
    }

    public function isEnabled(): bool
    {
        return $this->enabled !== false;
    }

    public function principalUri(): string
    {
        return 'principals/'.$this->username;
    }

    public function principal(): ?Principal
    {
        return Principal::forUsername((string) $this->username);
    }

    public function getAuthIdentifierName(): string
    {
        return $this->getKeyName();
    }

    public function getAuthIdentifier(): mixed
    {
        return $this->getKey();
    }

    public function getAuthPasswordName(): string
    {
        return 'digest';
    }

    public function getAuthPassword(): string
    {
        return (string) $this->digest;
    }

    public function getRememberToken(): string
    {
        return '';
    }

    public function setRememberToken($value): void {}

    public function getRememberTokenName(): string
    {
        return '';
    }

    public function getProviderName(): string
    {
        return 'users';
    }
}
