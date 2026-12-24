<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;

/**
 * A snoozed thread of a mail account (#401). Times are Unix seconds.
 *
 * @property int $id
 * @property int $account_id
 * @property int $thread_id
 * @property int $snoozed_until
 * @property bool $woken
 */
final class MailSnooze extends Model
{
    use UsesWgwConnection;

    protected $table = 'mail_snoozes';

    public $timestamps = false;

    /** @var list<string> */
    protected $guarded = ['id'];

    /** @var array<string, string> */
    protected $casts = [
        'id' => 'integer',
        'account_id' => 'integer',
        'thread_id' => 'integer',
        'snoozed_until' => 'integer',
        'woken' => 'boolean',
    ];
}
