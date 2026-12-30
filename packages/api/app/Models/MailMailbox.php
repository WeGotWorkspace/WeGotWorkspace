<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;

/**
 * A folder of a mail account in the index (#401). Times are Unix seconds.
 *
 * @property int $id
 * @property int $account_id
 * @property string $imap_name
 * @property string $name_hash
 * @property string $name
 * @property int|null $parent_id
 * @property string|null $role
 * @property string|null $detected_role what SPECIAL-USE and the name say; `role` is the chosen one, else this
 * @property int $sort_order
 * @property int|null $uidvalidity
 * @property int|null $uidnext
 * @property int|null $highest_modseq
 * @property int|null $lowest_indexed_uid
 * @property bool $fully_indexed
 * @property int $total_emails
 * @property int $unread_emails
 * @property int|null $synced_at
 */
final class MailMailbox extends Model
{
    use UsesWgwConnection;

    protected $table = 'mail_mailboxes';

    public $timestamps = false;

    /** @var list<string> */
    protected $guarded = ['id'];

    /** @var array<string, string> */
    protected $casts = [
        'id' => 'integer',
        'account_id' => 'integer',
        'parent_id' => 'integer',
        'sort_order' => 'integer',
        'uidvalidity' => 'integer',
        'uidnext' => 'integer',
        'highest_modseq' => 'integer',
        'lowest_indexed_uid' => 'integer',
        'fully_indexed' => 'boolean',
        'total_emails' => 'integer',
        'unread_emails' => 'integer',
        'synced_at' => 'integer',
    ];
}
