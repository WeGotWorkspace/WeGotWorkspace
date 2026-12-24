<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Carbon;

/**
 * One OIDC authorization request, from start to callback (Epic #2569).
 *
 * @property int $id
 * @property string $flow_hash SHA-256 of the flow id that only the browser cookie holds
 * @property string $purpose
 * @property string $issuer
 * @property string $client_id
 * @property string $redirect_uri
 * @property string $client_auth none|client_secret_basic|client_secret_post
 * @property string $state
 * @property string $nonce
 * @property string $code_verifier encrypted
 * @property string $context encrypted JSON
 * @property int|null $max_age
 * @property Carbon $created_at
 * @property Carbon $expires_at
 * @property Carbon|null $consumed_at
 */
final class OidcFlow extends Model
{
    use UsesWgwConnection;

    protected $table = 'oidc_flows';

    public $timestamps = false;

    /** @var list<string> */
    protected $fillable = [
        'flow_hash', 'purpose', 'issuer', 'client_id', 'redirect_uri', 'client_auth',
        'state', 'nonce', 'code_verifier', 'context', 'max_age', 'created_at', 'expires_at', 'consumed_at',
    ];

    /** @var list<string> */
    protected $hidden = ['code_verifier', 'context'];

    /** @var array<string, string> */
    protected $casts = [
        'max_age' => 'integer',
        'created_at' => 'datetime',
        'expires_at' => 'datetime',
        'consumed_at' => 'datetime',
    ];
}
