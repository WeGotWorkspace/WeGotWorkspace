<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;

/**
 * Columns on the wgw table. Larastan does not see `$this->wgw()` migrations.
 *
 * @property string $code_hash
 * @property string $grant_id
 * @property string $username
 * @property string $client_id
 * @property string $redirect_uri
 * @property string $code_challenge
 * @property string|null $nonce
 * @property string $scope
 * @property string $sid
 * @property int $auth_time
 * @property string $amr
 * @property int $expires_at
 * @property int|null $consumed_at
 */
final class FederationAuthCode extends Model
{
    use UsesWgwConnection;

    protected $table = 'federation_auth_codes';

    protected $primaryKey = 'code_hash';

    protected $keyType = 'string';

    public $incrementing = false;

    public $timestamps = false;

    /** @var list<string> */
    protected $guarded = [];
}
