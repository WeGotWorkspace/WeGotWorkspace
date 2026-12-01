<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Carbon;

/**
 * One stored outside preview image or site icon (#2492). The bytes live on
 * the data disk at {@see storageKey()}.
 *
 * @property string $id hex SHA-256 of the bytes
 * @property int $bytes
 * @property string $mime
 * @property int $width
 * @property int $height
 * @property Carbon $last_used_at
 * @property Carbon|null $embedded_at set once a sent message embeds it
 */
final class LinkPreviewImage extends Model
{
    use UsesWgwConnection;

    protected $table = 'link_preview_images';

    public $incrementing = false;

    protected $keyType = 'string';

    public $timestamps = false;

    /** @var list<string> */
    protected $fillable = [
        'id',
        'bytes',
        'mime',
        'width',
        'height',
        'last_used_at',
        'embedded_at',
    ];

    /** @var array<string, string> */
    protected $casts = [
        'bytes' => 'integer',
        'width' => 'integer',
        'height' => 'integer',
        'last_used_at' => 'datetime',
        'embedded_at' => 'datetime',
    ];

    public static function storageKey(string $id): string
    {
        return 'link-preview-images/'.substr($id, 0, 2).'/'.$id;
    }
}
