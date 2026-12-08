<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;

/**
 * Columns on the wgw table. Larastan does not see `$this->wgw()` migrations.
 *
 * @property string $client_id
 * @property string $name
 * @property string|null $secret_hash
 * @property string $redirect_uris JSON list
 * @property string|null $post_logout_redirect_uris JSON list
 * @property string|null $backchannel_logout_uri
 * @property string $origin
 * @property string $created_at
 */
final class FederationClient extends Model
{
    use UsesWgwConnection;

    protected $table = 'federation_clients';

    protected $primaryKey = 'client_id';

    protected $keyType = 'string';

    public $incrementing = false;

    public $timestamps = false;

    /** @var list<string> */
    protected $guarded = [];
}
