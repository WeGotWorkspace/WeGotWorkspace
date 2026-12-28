<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Carbon;

/**
 * A person's working hours (#2933). Columns on the wgw table.
 *
 * @property string $principal_uri
 * @property bool $enabled
 * @property string|null $time_zone
 * @property string $days
 * @property Carbon $updated_at
 */
final class CalendarWorkingHours extends Model
{
    use UsesWgwConnection;

    protected $table = 'calendar_working_hours';

    protected $primaryKey = 'principal_uri';

    public $incrementing = false;

    protected $keyType = 'string';

    public $timestamps = false;

    protected $dateFormat = 'Y-m-d H:i:s.u';

    /** @var list<string> */
    protected $fillable = [
        'principal_uri',
        'enabled',
        'time_zone',
        'days',
        'updated_at',
    ];

    /** @var array<string, string> */
    protected $casts = [
        'enabled' => 'boolean',
        'updated_at' => 'datetime',
    ];
}
