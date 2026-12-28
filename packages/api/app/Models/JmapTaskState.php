<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Carbon;

/**
 * Columns on the wgw table. Larastan does not see `$this->wgw()` migrations.
 *
 * @property int $id
 * @property string $username
 * @property string $task_id
 * @property string $task_list_id
 * @property string $object_uri
 * @property string|null $etag
 * @property Carbon|null $created_at
 * @property Carbon|null $updated_at
 */
final class JmapTaskState extends Model
{
    use UsesWgwConnection;

    protected $table = 'jmap_task_states';

    protected $fillable = [
        'username',
        'task_id',
        'task_list_id',
        'object_uri',
        'etag',
    ];
}
