<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;

/**
 * A sender whose remote images a user always loads (#401). `address` is lower-case;
 * `created_at` is Unix seconds.
 *
 * @property int $id
 * @property string $username
 * @property string $address
 * @property int $created_at
 */
final class MailImageSender extends Model
{
    use UsesWgwConnection;

    protected $table = 'mail_image_senders';

    public $timestamps = false;

    /** @var list<string> */
    protected $guarded = ['id'];

    /** @var array<string, string> */
    protected $casts = [
        'id' => 'integer',
        'created_at' => 'integer',
    ];
}
