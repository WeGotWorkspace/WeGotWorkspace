<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use App\Services\Mail\MailAccountStore;
use Illuminate\Database\Eloquent\Model;

/**
 * A connected IMAP and SMTP account (#401): a user's personal mailbox
 * (`owner_type` user, `owner_id` username) or a Team's mailbox (`owner_type`
 * team, `owner_id` Team slug). Read passwords through {@see MailAccountStore},
 * never from the `*_enc` columns. Times are Unix seconds.
 *
 * @property int $id
 * @property string $jmap_id
 * @property string $owner_type
 * @property string $owner_id
 * @property string $display_name
 * @property string $email
 * @property string $imap_host
 * @property int $imap_port
 * @property string $imap_security
 * @property string $imap_login
 * @property string $imap_password_enc
 * @property string $smtp_host
 * @property int $smtp_port
 * @property string $smtp_security
 * @property string|null $smtp_login
 * @property string|null $smtp_password_enc
 * @property string $status
 * @property string|null $last_error_code
 * @property string $sent_copy
 * @property string|null $folder_roles JSON {role: IMAP folder name}, the folders a person chose (MailFolderRoles)
 * @property string|null $drive_folder_id FileNode id of the Drive folder attachments save into (MailAccountDriveFolder)
 * @property int|null $last_fetched_at
 * @property int|null $next_fetch_at
 * @property int $state_seq
 * @property int $created_at
 * @property int $updated_at
 */
final class MailAccount extends Model
{
    use UsesWgwConnection;

    public const OWNER_USER = 'user';

    public const OWNER_TEAM = 'team';

    public const STATUS_OK = 'ok';

    public const STATUS_NEEDS_ATTENTION = 'attention';

    /** The provider files its own copy of sent mail in Sent. */
    public const SENT_COPY_SERVER = 'server';

    /** We APPEND the sent message to Sent ourselves. */
    public const SENT_COPY_APPEND = 'append';

    public const SENT_COPY_UNKNOWN = 'unknown';

    protected $table = 'mail_accounts';

    public $timestamps = false;

    /** @var list<string> */
    protected $guarded = ['id'];

    /** @var array<string, string> */
    protected $casts = [
        'imap_port' => 'integer',
        'smtp_port' => 'integer',
        'last_fetched_at' => 'integer',
        'next_fetch_at' => 'integer',
        'state_seq' => 'integer',
        'created_at' => 'integer',
        'updated_at' => 'integer',
    ];

    public function isTeam(): bool
    {
        return $this->owner_type === self::OWNER_TEAM;
    }
}
