<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;

/**
 * One entry of a mail account's change log (#401). `type` is Mailbox,
 * Email or Thread; `kind` is c (created), u (updated) or d (destroyed).
 *
 * @property int $id
 * @property int $account_id
 * @property int $seq
 * @property string $type
 * @property int $object_id
 * @property string $kind
 */
final class MailChange extends Model
{
    use UsesWgwConnection;

    protected $table = 'mail_changes';

    public $timestamps = false;

    /** @var list<string> */
    protected $guarded = ['id'];

    /** @var array<string, string> */
    protected $casts = [
        'id' => 'integer',
        'account_id' => 'integer',
        'seq' => 'integer',
        'object_id' => 'integer',
    ];
}
