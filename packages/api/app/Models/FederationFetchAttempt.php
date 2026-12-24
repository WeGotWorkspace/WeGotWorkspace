<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;

/**
 * Columns on the wgw table. Larastan does not see `$this->wgw()` migrations.
 *
 * @property int $id
 * @property string $origin_hash
 * @property string $attempted_at
 */
final class FederationFetchAttempt extends Model
{
    use UsesWgwConnection;

    protected $table = 'federation_fetch_attempts';

    public $timestamps = false;

    /** @var list<string> */
    protected $guarded = [];
}
