<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;

/**
 * One stored Yjs v2 update of a collab document (#2446). The bytes live on
 * the data disk under `blob_key`; the server never parses them.
 *
 * @property int $id
 * @property string $document_id
 * @property string $epoch
 * @property int $seq
 * @property int $bytes
 * @property string $blob_key
 * @property int|null $calendar_object_id
 */
final class CollabUpdateLogEntry extends Model
{
    use UsesWgwConnection;

    public const UPDATED_AT = null;

    protected $table = 'collab_update_log';

    /** @var list<string> */
    protected $fillable = [
        'document_id',
        'epoch',
        'seq',
        'bytes',
        'blob_key',
        'calendar_object_id',
        'created_at',
    ];

    /** @var array<string, string> */
    protected $casts = [
        'seq' => 'integer',
        'bytes' => 'integer',
        'calendar_object_id' => 'integer',
    ];
}
