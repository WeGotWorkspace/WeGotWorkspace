<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Carbon;

/**
 * Save swap ledger (Epic #2399): a document moved from `path_key` to a
 * temporary name. A temp file moved back onto that path within 10 minutes
 * adopts the document's history.
 *
 * @property int $id
 * @property string $path_key_hash
 * @property string $path_key
 * @property string $document_id
 * @property Carbon|null $created_at
 */
final class FileVersionSwap extends Model
{
    use UsesWgwConnection;

    public const UPDATED_AT = null;

    protected $table = 'file_version_swaps';

    /** @var list<string> */
    protected $fillable = ['path_key_hash', 'path_key', 'document_id', 'created_at'];

    protected function casts(): array
    {
        return ['created_at' => 'datetime'];
    }
}
