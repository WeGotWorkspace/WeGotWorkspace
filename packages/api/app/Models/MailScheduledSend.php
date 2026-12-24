<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;

/**
 * A draft of a mail account to send later (#401), by its Message-ID. Times are Unix seconds.
 *
 * @property int $id
 * @property int $account_id
 * @property string $message_id
 * @property string $username who scheduled it; the send needs that user to still reach the mailbox
 * @property int $send_at
 * @property string $state pending, sending, submitted or failed
 * @property int $next_attempt_at
 * @property int $attempts
 * @property int|null $claimed_at
 * @property string|null $last_error
 */
final class MailScheduledSend extends Model
{
    use UsesWgwConnection;

    public const PENDING = 'pending';

    public const SENDING = 'sending';

    public const SUBMITTED = 'submitted';

    public const FAILED = 'failed';

    protected $table = 'mail_scheduled_sends';

    public $timestamps = false;

    /** @var list<string> */
    protected $guarded = ['id'];

    /** @var array<string, string> */
    protected $casts = [
        'id' => 'integer',
        'account_id' => 'integer',
        'send_at' => 'integer',
        'next_attempt_at' => 'integer',
        'attempts' => 'integer',
        'claimed_at' => 'integer',
    ];
}
