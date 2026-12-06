<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;

/**
 * Columns on the wgw table. Larastan does not see `$this->wgw()` migrations.
 *
 * @property string $token_hash
 * @property string $grant_id
 * @property int $seq
 * @property int|null $presented_at
 * @property int|null $superseded_at
 * @property int $expires_at
 * @property int|null $revoked_at
 */
final class FederationRefreshToken extends Model
{
    use UsesWgwConnection;

    protected $table = 'federation_refresh_tokens';

    protected $primaryKey = 'token_hash';

    protected $keyType = 'string';

    public $incrementing = false;

    public $timestamps = false;

    /** @var list<string> */
    protected $guarded = [];
}
