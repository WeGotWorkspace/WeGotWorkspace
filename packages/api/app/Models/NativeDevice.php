<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;

/**
 * A native client's device. Its id is the family of its refresh tokens, so it is signed in
 * exactly as long as that family is live.
 *
 * @property string $id
 * @property string $username
 * @property string $client_id
 * @property string $label
 * @property int $created_at
 * @property int $last_used_at
 */
final class NativeDevice extends Model
{
    use UsesWgwConnection;

    protected $table = 'native_devices';

    protected $keyType = 'string';

    public $incrementing = false;

    public $timestamps = false;

    /** @var list<string> */
    protected $guarded = [];
}
