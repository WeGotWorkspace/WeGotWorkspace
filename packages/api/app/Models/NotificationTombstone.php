<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use App\Services\Notify\NotificationChangeLog;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Carbon;

/**
 * A deleted notification, kept so Notification/changes can report it as
 * destroyed. Pruned after {@see NotificationChangeLog::TOMBSTONE_DAYS}.
 *
 * @property string $id the notification's id
 * @property string $principal
 * @property int $modseq sequence of the delete
 * @property int $created_modseq sequence the notification was created at
 * @property Carbon $destroyed_at
 */
final class NotificationTombstone extends Model
{
    use UsesWgwConnection;

    protected $table = 'notification_tombstones';

    public $incrementing = false;

    protected $keyType = 'string';

    public $timestamps = false;

    /** @var list<string> */
    protected $fillable = ['id', 'principal', 'modseq', 'created_modseq', 'destroyed_at'];

    /** @var array<string, string> */
    protected $casts = [
        'modseq' => 'integer',
        'created_modseq' => 'integer',
        'destroyed_at' => 'datetime',
    ];
}
