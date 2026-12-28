<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;

/**
 * The current epoch of one collab document (#2446). No row means `e0`
 * with an empty log.
 *
 * @property string $document_id
 * @property string $epoch
 * @property string|null $parent
 * @property string|null $base_etag
 * @property int $last_seq
 * @property int|null $compacted_bytes
 * @property int|null $calendar_object_id
 */
final class CollabEpoch extends Model
{
    use UsesWgwConnection;

    protected $table = 'collab_epochs';

    protected $primaryKey = 'document_id';

    public $incrementing = false;

    protected $keyType = 'string';

    /** @var list<string> */
    protected $fillable = [
        'document_id',
        'epoch',
        'parent',
        'base_etag',
        'last_seq',
        'compacted_bytes',
        'calendar_object_id',
    ];

    /** @var array<string, string> */
    protected $casts = [
        'last_seq' => 'integer',
        'compacted_bytes' => 'integer',
        'calendar_object_id' => 'integer',
    ];
}
