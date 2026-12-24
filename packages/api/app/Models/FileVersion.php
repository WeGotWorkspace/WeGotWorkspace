<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Carbon;

/**
 * One version of a text file (Epic #2399, spec § Data model). Columns on the
 * wgw table; Larastan does not see `$this->wgw()` migrations.
 *
 * `kind` is `open` (the head: no blob, its content is the Drive file),
 * `keyframe` (full content) or `delta` (a script back from the next higher
 * `seq`). `effective_time` is `client_time` clamped, or `sealed_at`.
 *
 * @property int $id
 * @property string $version_id
 * @property string $document_id
 * @property string|null $parent_version_id
 * @property string|null $merge_parent_version_id
 * @property int|null $seq
 * @property string $kind
 * @property string|null $blob_key
 * @property string $content_sha256
 * @property int $size_bytes
 * @property int $stored_bytes
 * @property Carbon|null $opened_at
 * @property Carbon|null $last_write_at
 * @property Carbon|null $sealed_at
 * @property Carbon|null $client_time
 * @property Carbon|null $effective_time
 * @property list<string>|null $saved_by
 * @property list<string>|null $edited_by
 * @property string|null $name
 * @property string|null $label
 * @property string|null $restored_from_version_id
 * @property bool $gap_after
 * @property bool $pending_merge
 * @property int|null $observed_size
 * @property int|null $observed_mtime
 * @property string|null $client_checkpoint_id
 * @property array<string, mixed>|null $meta
 * @property Carbon|null $created_at
 * @property Carbon|null $updated_at
 */
final class FileVersion extends Model
{
    use UsesWgwConnection;

    public const KIND_OPEN = 'open';

    public const KIND_KEYFRAME = 'keyframe';

    public const KIND_DELTA = 'delta';

    public const LABEL_GENESIS = 'genesis';

    public const LABEL_BEFORE_OVERWRITE = 'before_overwrite';

    public const LABEL_BEFORE_RESTORE = 'before_restore';

    public const LABEL_RESTORED_FROM = 'restored_from';

    public const LABEL_OFFLINE = 'offline';

    public const LABEL_AFTER_GAP = 'after_gap';

    /** Labels thinning never removes. */
    public const KEPT_LABELS = [
        self::LABEL_GENESIS,
        self::LABEL_BEFORE_OVERWRITE,
        self::LABEL_BEFORE_RESTORE,
        self::LABEL_RESTORED_FROM,
        self::LABEL_AFTER_GAP,
    ];

    protected $table = 'file_versions';

    /** @var list<string> */
    protected $fillable = [
        'version_id',
        'document_id',
        'parent_version_id',
        'merge_parent_version_id',
        'seq',
        'kind',
        'blob_key',
        'content_sha256',
        'size_bytes',
        'stored_bytes',
        'opened_at',
        'last_write_at',
        'sealed_at',
        'client_time',
        'effective_time',
        'saved_by',
        'edited_by',
        'name',
        'label',
        'restored_from_version_id',
        'gap_after',
        'pending_merge',
        'observed_size',
        'observed_mtime',
        'client_checkpoint_id',
        'meta',
    ];

    protected function casts(): array
    {
        return [
            'seq' => 'integer',
            'size_bytes' => 'integer',
            'stored_bytes' => 'integer',
            'opened_at' => 'datetime',
            'last_write_at' => 'datetime',
            'sealed_at' => 'datetime',
            'client_time' => 'datetime',
            'effective_time' => 'datetime',
            'saved_by' => 'array',
            'edited_by' => 'array',
            'gap_after' => 'boolean',
            'pending_merge' => 'boolean',
            'observed_size' => 'integer',
            'observed_mtime' => 'integer',
            'meta' => 'array',
        ];
    }

    public function isOpen(): bool
    {
        return $this->kind === self::KIND_OPEN;
    }
}
