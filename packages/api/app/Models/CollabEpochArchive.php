<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Carbon;

/**
 * The final state of an old epoch (#2446): its base and the entries that
 * remained, as one framed blob on the data disk. Peers still on that epoch
 * rebase from it.
 *
 * @property int $id
 * @property string $document_id
 * @property string $epoch
 * @property int $bytes
 * @property string $blob_key
 * @property int|null $calendar_object_id
 * @property Carbon|null $created_at
 */
final class CollabEpochArchive extends Model
{
    use UsesWgwConnection;

    public const UPDATED_AT = null;

    protected $table = 'collab_epoch_archives';

    /** @var list<string> */
    protected $fillable = [
        'document_id',
        'epoch',
        'bytes',
        'blob_key',
        'calendar_object_id',
        'created_at',
    ];

    /** @var array<string, string> */
    protected $casts = [
        'bytes' => 'integer',
        'calendar_object_id' => 'integer',
        'created_at' => 'datetime',
    ];
}
