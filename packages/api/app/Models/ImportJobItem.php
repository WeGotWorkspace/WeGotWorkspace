<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;

/**
 * Columns on the wgw table. Larastan does not see `$this->wgw()` migrations.
 *
 * @property int $id
 * @property string $job_id
 * @property int $seq
 * @property int $byte_offset
 * @property int $byte_length
 */
final class ImportJobItem extends Model
{
    use UsesWgwConnection;

    public $timestamps = false;

    protected $table = 'import_job_items';

    protected $fillable = ['job_id', 'seq', 'byte_offset', 'byte_length'];

    protected function casts(): array
    {
        return [
            'seq' => 'integer',
            'byte_offset' => 'integer',
            'byte_length' => 'integer',
        ];
    }
}
