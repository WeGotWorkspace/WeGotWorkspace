<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use App\Services\Notify\NotificationChangeLog;
use App\Services\Notify\NotificationInboxMarkers;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Support\Carbon;

/**
 * Columns on the wgw table. Larastan does not see `$this->wgw()` migrations.
 *
 * @property string $id
 * @property string $principal
 * @property string $event_id
 * @property string $domain
 * @property string $action
 * @property string $title
 * @property string|null $body
 * @property string $navigate
 * @property string|null $tag
 * @property string|null $project_id
 * @property string|null $group_slug
 * @property string $dedupe_key
 * @property Carbon|null $read_at
 * @property Carbon $created_at
 * @property array<string, mixed>|null $data
 * @property int $modseq sequence of the row's last change (the JMAP `Notification` state it is new in)
 * @property int $created_modseq sequence the row was created at
 */
final class Notification extends Model
{
    use UsesWgwConnection;

    protected $table = 'notifications';

    public $incrementing = false;

    protected $keyType = 'string';

    public $timestamps = false;

    /** @var list<string> */
    protected $fillable = [
        'id',
        'principal',
        'event_id',
        'domain',
        'action',
        'data',
        'title',
        'body',
        'navigate',
        'tag',
        'project_id',
        'group_slug',
        'dedupe_key',
        'read_at',
        'created_at',
        'modseq',
        'created_modseq',
    ];

    /** @var array<string, string> */
    protected $casts = [
        'data' => 'array',
        'read_at' => 'datetime',
        'created_at' => 'datetime',
        'modseq' => 'integer',
        'created_modseq' => 'integer',
    ];

    /**
     * Create, supersede, read and clear each take the principal's next inbox
     * sequence (the `Notification` push and JMAP state, #1660): a created or
     * changed row carries it in `modseq`, a deleted one leaves a tombstone
     * with it, so Notification/changes can report the write. {@see save()}
     * and {@see delete()} run in a transaction, so the new state and the row
     * become visible together. Mass `query()->update()` and `query()->delete()`
     * skip model events: they go through {@see NotificationChangeLog}.
     */
    protected static function booted(): void
    {
        self::creating(static function (self $row): void {
            $seq = app(NotificationInboxMarkers::class)->next((string) $row->principal);
            $row->modseq = $seq;
            $row->created_modseq = $seq;
        });
        self::updating(static function (self $row): void {
            $row->modseq = app(NotificationInboxMarkers::class)->next((string) $row->principal);
        });
        self::deleting(static function (self $row): void {
            NotificationTombstone::query()->insert([
                'id' => (string) $row->id,
                'principal' => strtolower((string) $row->principal),
                'modseq' => app(NotificationInboxMarkers::class)->next((string) $row->principal),
                'created_modseq' => (int) $row->created_modseq,
                'destroyed_at' => Carbon::now(),
            ]);
        });
    }

    /** @param  array<string, mixed>  $options */
    public function save(array $options = []): bool
    {
        return $this->getConnection()->transaction(fn (): bool => parent::save($options));
    }

    public function delete(): ?bool
    {
        return $this->getConnection()->transaction(fn (): ?bool => parent::delete());
    }

    /** @return HasMany<NotificationDelivery, $this> */
    public function deliveries(): HasMany
    {
        return $this->hasMany(NotificationDelivery::class, 'notification_id');
    }
}
