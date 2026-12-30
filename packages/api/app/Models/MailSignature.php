<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;

/**
 * One of a user's mail signatures (#401), the JMAP type `MailSignature`. `owners` is a JSON
 * list of the mailboxes it is for, by owner: `user` or `team:{slug}`. Times are Unix seconds.
 *
 * @property int $id
 * @property string $username
 * @property string|null $client_id
 * @property string $name
 * @property string $text
 * @property int $sort_order
 * @property string $owners
 * @property int $version
 * @property int $created_at
 * @property int $updated_at
 */
final class MailSignature extends Model
{
    use UsesWgwConnection;

    protected $table = 'mail_signatures';

    public $timestamps = false;

    /** @var list<string> */
    protected $guarded = ['id'];

    /** @var array<string, string> */
    protected $casts = [
        'id' => 'integer',
        'sort_order' => 'integer',
        'version' => 'integer',
        'created_at' => 'integer',
        'updated_at' => 'integer',
    ];
}
