<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;

/**
 * One message row of the mail index (#401). Ids, flags, envelope and a short preview, never the body. Times are Unix seconds.
 *
 * @property int $id
 * @property int $account_id
 * @property int $mailbox_id
 * @property int $uid
 * @property int $thread_id
 * @property string|null $message_id
 * @property string|null $in_reply_to
 * @property string|null $references
 * @property string|null $subject
 * @property string|null $from_json
 * @property string|null $to_json
 * @property string|null $cc_json
 * @property string|null $bcc_json
 * @property string|null $reply_to_json
 * @property int|null $sent_at
 * @property int $received_at
 * @property int $size
 * @property string|null $keywords
 * @property int|null $modseq
 * @property bool $has_attachment
 * @property string|null $preview
 * @property string|null $search_text
 */
final class MailMessage extends Model
{
    use UsesWgwConnection;

    protected $table = 'mail_messages';

    public $timestamps = false;

    /** @var list<string> */
    protected $guarded = ['id'];

    /** @var array<string, string> */
    protected $casts = [
        'id' => 'integer',
        'account_id' => 'integer',
        'mailbox_id' => 'integer',
        'uid' => 'integer',
        'thread_id' => 'integer',
        'sent_at' => 'integer',
        'received_at' => 'integer',
        'size' => 'integer',
        'modseq' => 'integer',
        'has_attachment' => 'boolean',
    ];
}
