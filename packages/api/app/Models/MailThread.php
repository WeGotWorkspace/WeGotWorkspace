<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;

/**
 * A conversation of a mail account in the index (#401). Its messages share a thread key.
 *
 * @property int $id
 * @property int $account_id
 * @property string $thread_key
 */
final class MailThread extends Model
{
    use UsesWgwConnection;

    protected $table = 'mail_threads';

    public $timestamps = false;

    /** @var list<string> */
    protected $guarded = ['id'];

    /** @var array<string, string> */
    protected $casts = [
        'id' => 'integer',
        'account_id' => 'integer',
    ];
}
