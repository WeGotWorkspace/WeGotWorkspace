<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;

/**
 * Columns on the wgw table. Larastan does not see `$this->wgw()` migrations.
 *
 * @property string $id
 * @property string $username
 * @property string $client_hash
 * @property string $client_id
 * @property string $host_origin
 * @property string $client_name
 * @property string|null $scopes JSON list of the consented scopes
 * @property string|null $last_sid
 * @property int|null $last_auth_time
 * @property string|null $last_amr JSON list
 * @property string|null $first_used_at
 * @property string|null $last_used_at
 * @property string|null $revoked_at
 * @property string $created_at
 */
final class FederationGrant extends Model
{
    use UsesWgwConnection;

    protected $table = 'federation_grants';

    protected $primaryKey = 'id';

    protected $keyType = 'string';

    public $incrementing = false;

    public $timestamps = false;

    /** @var list<string> */
    protected $guarded = [];
}
