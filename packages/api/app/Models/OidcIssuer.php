<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Carbon;

/**
 * Cache of one approved OIDC issuer's discovery document and key set.
 *
 * @property int $id
 * @property string $issuer
 * @property string|null $metadata JSON
 * @property Carbon|null $metadata_fetched_at
 * @property Carbon|null $metadata_claimed_at
 * @property string|null $jwks JSON
 * @property Carbon|null $jwks_fetched_at
 * @property Carbon|null $jwks_claimed_at
 * @property Carbon $created_at
 */
final class OidcIssuer extends Model
{
    use UsesWgwConnection;

    protected $table = 'oidc_issuers';

    public $timestamps = false;

    /** @var list<string> */
    protected $fillable = ['issuer', 'metadata', 'metadata_fetched_at', 'metadata_claimed_at', 'jwks', 'jwks_fetched_at', 'jwks_claimed_at', 'created_at'];

    /** @var array<string, string> */
    protected $casts = [
        'metadata_fetched_at' => 'datetime',
        'metadata_claimed_at' => 'datetime',
        'jwks_fetched_at' => 'datetime',
        'jwks_claimed_at' => 'datetime',
        'created_at' => 'datetime',
    ];
}
