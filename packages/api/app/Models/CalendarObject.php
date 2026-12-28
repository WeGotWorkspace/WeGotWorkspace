<?php

declare(strict_types=1);

namespace App\Models;

use App\Dav\Storage\DavPayload;
use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * Columns on the wgw table. Larastan does not see `$this->wgw()` migrations.
 * Nullability follows Sabre's MySQL and SQLite bundles: nullable when either allows NULL.
 *
 * @property int $id
 * @property string|null $calendardata
 * @property string|null $uri
 * @property int $calendarid
 * @property int|null $lastmodified
 * @property string|null $etag
 * @property int $size
 * @property string|null $componenttype
 * @property int|null $firstoccurence
 * @property int|null $lastoccurence
 * @property string|null $uid
 */
final class CalendarObject extends Model
{
    use UsesWgwConnection;

    protected $table = 'calendarobjects';

    public $timestamps = false;

    /** @var list<string> */
    protected $fillable = [
        'calendardata',
        'uri',
        'calendarid',
        'lastmodified',
        'etag',
        'size',
        'componenttype',
        'firstoccurence',
        'lastoccurence',
        'uid',
    ];

    /**
     * Storage seam (#3037): the data column passes through DavPayloadCodec.
     *
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return [
            'calendardata' => DavPayload::class,
        ];
    }

    /** @return BelongsTo<Calendar, $this> */
    public function calendar(): BelongsTo
    {
        return $this->belongsTo(Calendar::class, 'calendarid');
    }
}
