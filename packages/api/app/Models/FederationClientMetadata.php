<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;

/**
 * Columns on the wgw table. Larastan does not see `$this->wgw()` migrations.
 *
 * @property string $client_hash
 * @property string $client_id
 * @property string $origin
 * @property string $name
 * @property string $redirect_uris JSON list
 * @property string|null $post_logout_redirect_uris JSON list
 * @property string|null $backchannel_logout_uri
 * @property string $fetched_at
 */
final class FederationClientMetadata extends Model
{
    use UsesWgwConnection;

    protected $table = 'federation_client_metadata';

    protected $primaryKey = 'client_hash';

    protected $keyType = 'string';

    public $incrementing = false;

    public $timestamps = false;

    /** @var list<string> */
    protected $guarded = [];
}
