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
 * @property string $job_id
 * @property string $username
 * @property string $kind
 * @property string $target_id
 * @property string $blob_id
 * @property int $item_count
 * @property int $item_cursor
 * @property int $created_count
 * @property int $already_there_count
 * @property int $too_large_count
 * @property int $failed_count
 * @property string|null $first_errors
 * @property string $status
 * @property Carbon $expires_at
 * @property Carbon|null $created_at
 * @property Carbon|null $updated_at
 */
final class ImportJob extends Model
{
    use UsesWgwConnection;

    protected $table = 'import_jobs';

    protected $fillable = [
        'job_id',
        'username',
        'kind',
        'target_id',
        'blob_id',
        'item_count',
        'item_cursor',
        'created_count',
        'already_there_count',
        'too_large_count',
        'failed_count',
        'first_errors',
        'status',
        'expires_at',
    ];

    protected function casts(): array
    {
        return [
            'item_count' => 'integer',
            'item_cursor' => 'integer',
            'created_count' => 'integer',
            'already_there_count' => 'integer',
            'too_large_count' => 'integer',
            'failed_count' => 'integer',
            'expires_at' => 'datetime',
        ];
    }
}
