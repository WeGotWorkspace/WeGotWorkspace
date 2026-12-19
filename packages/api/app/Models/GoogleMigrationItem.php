<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;

/**
 * What a Google item looked like when it was moved (Epic #2930), for the delta pass.
 *
 * @property int $id
 * @property string $owner WGW username or Team slug
 * @property string $type
 * @property string $google_id
 * @property string $fingerprint sha256 of the Google source, or of its modifiedTime + md5
 * @property string $ref where it landed (calendar id, Drive path)
 */
final class GoogleMigrationItem extends Model
{
    use UsesWgwConnection;

    protected $table = 'google_migration_items';

    /** @var list<string> */
    protected $fillable = ['owner', 'type', 'google_id', 'fingerprint', 'ref'];
}
