<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;

/**
 * Columns on the wgw table. Larastan does not see `$this->wgw()` migrations.
 *
 * @property string $code_hash
 * @property string $username
 * @property string $client_id
 * @property string $redirect_uri
 * @property string $code_challenge
 * @property string $label
 * @property int $access_token_epoch
 * @property int $expires_at
 * @property int|null $consumed_at
 * @property string|null $device_id
 * @property int|null $replayed_at
 */
final class NativeAuthCode extends Model
{
    use UsesWgwConnection;

    protected $table = 'native_auth_codes';

    protected $primaryKey = 'code_hash';

    protected $keyType = 'string';

    public $incrementing = false;

    public $timestamps = false;

    /** @var list<string> */
    protected $guarded = [];
}
