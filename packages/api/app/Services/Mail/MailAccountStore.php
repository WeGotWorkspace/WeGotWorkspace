<?php

declare(strict_types=1);

namespace App\Services\Mail;

use App\Models\MailAccount;
use App\Models\MailChange;
use App\Models\MailMailbox;
use App\Models\MailMessage;
use App\Models\MailScheduledSend;
use App\Models\MailSnooze;
use App\Models\MailThread;
use App\Support\DataDirSecretBox;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

/**
 * Reads and writes mail account rows. Passwords are encrypted under their own
 * key labels and decrypted only here, for a login.
 */
class MailAccountStore
{
    public const IMAP_SECRET_LABEL = 'mail-account|imap';

    public const SMTP_SECRET_LABEL = 'mail-account|smtp';

    /** Index models that hang off an account; removed with it. */
    public const INDEX_MODELS = [MailMessage::class, MailThread::class, MailMailbox::class, MailChange::class, MailSnooze::class, MailScheduledSend::class];

    public function __construct(private readonly DataDirSecretBox $secrets) {}

    public function find(string $ownerType, string $ownerId): ?MailAccount
    {
        return MailAccount::query()->where('owner_type', $ownerType)->where('owner_id', $ownerId)->first();
    }

    public function findByJmapId(string $jmapId): ?MailAccount
    {
        return MailAccount::query()->where('jmap_id', $jmapId)->first();
    }

    public function imap(MailAccount $account): MailServerSettings
    {
        return new MailServerSettings(
            $account->imap_host,
            $account->imap_port,
            $account->imap_security,
            $account->imap_login,
            $this->secrets->decrypt($account->imap_password_enc, self::IMAP_SECRET_LABEL),
        );
    }

    /** SMTP settings; an empty SMTP login or password falls back to the IMAP one. */
    public function smtp(MailAccount $account): MailServerSettings
    {
        $imap = $this->imap($account);
        $login = (string) $account->smtp_login;
        $password = (string) $account->smtp_password_enc;

        return new MailServerSettings(
            $account->smtp_host,
            $account->smtp_port,
            $account->smtp_security,
            $login !== '' ? $login : $imap->login,
            $password !== '' ? $this->secrets->decrypt($password, self::SMTP_SECRET_LABEL) : $imap->password,
        );
    }

    /**
     * Create or update. A null password keeps the stored one; an SMTP login
     * or password of null means "same as IMAP".
     *
     * @param  array{display_name: string, email: string, imap_host: string, imap_port: int, imap_security: string, imap_login: string, smtp_host: string, smtp_port: int, smtp_security: string, smtp_login: ?string}  $fields
     */
    public function save(string $ownerType, string $ownerId, array $fields, ?string $imapPassword, ?string $smtpPassword, bool $smtpPasswordGiven): MailAccount
    {
        $now = time();
        $account = $this->find($ownerType, $ownerId) ?? new MailAccount([
            'owner_type' => $ownerType,
            'owner_id' => $ownerId,
            'jmap_id' => self::newJmapId(),
            'created_at' => $now,
        ]);
        $serverChanged = $account->exists && (
            strcasecmp($account->imap_host, $fields['imap_host']) !== 0 || $account->imap_login !== $fields['imap_login']
        );
        $account->fill($fields);
        if ($imapPassword !== null) {
            $account->imap_password_enc = $this->secrets->encrypt($imapPassword, self::IMAP_SECRET_LABEL);
        }
        if ($smtpPasswordGiven) {
            $account->smtp_password_enc = $smtpPassword !== null && $smtpPassword !== ''
                ? $this->secrets->encrypt($smtpPassword, self::SMTP_SECRET_LABEL)
                : null;
        }
        $account->status = MailAccount::STATUS_OK;
        $account->last_error_code = null;
        $account->next_fetch_at = $now;
        $account->updated_at = $now;
        DB::connection('wgw')->transaction(function () use ($account, $serverChanged): void {
            if ($serverChanged) {
                // Another server is another mailbox: nothing indexed for the old one may survive.
                $account->sent_copy = MailAccount::SENT_COPY_UNKNOWN;
                $account->folder_roles = null;
                $this->dropIndex($account);
                // Earlier states fall below the change floor: clients answer cannotCalculateChanges.
                $account->state_seq++;
            }
            $account->save();
        });

        return $account;
    }

    public function markOk(MailAccount $account): void
    {
        $account->status = MailAccount::STATUS_OK;
        $account->last_error_code = null;
        $account->next_fetch_at = time();
        $account->updated_at = time();
        $account->save();
    }

    /** Remove an owner's account and its index, when the user or the Team itself is deleted. */
    public function deleteOwner(string $ownerType, string $ownerId): void
    {
        $account = $this->find($ownerType, $ownerId);
        if ($account !== null) {
            $this->delete($account);
        }
    }

    public function markNeedsAttention(MailAccount $account, string $errorCode): void
    {
        $account->status = MailAccount::STATUS_NEEDS_ATTENTION;
        $account->last_error_code = $errorCode;
        $account->updated_at = time();
        $account->save();
    }

    public function delete(MailAccount $account): void
    {
        DB::connection('wgw')->transaction(function () use ($account): void {
            $this->dropIndex($account);
            $account->delete();
        });
    }

    private function dropIndex(MailAccount $account): void
    {
        if (! $account->exists) {
            return;
        }
        foreach (self::INDEX_MODELS as $model) {
            $model::query()->where('account_id', $account->id)->delete();
        }
    }

    /** `mail-` plus ten lowercase letters and digits: never a host or a login. */
    private static function newJmapId(): string
    {
        return 'mail-'.strtolower(Str::random(10));
    }
}
