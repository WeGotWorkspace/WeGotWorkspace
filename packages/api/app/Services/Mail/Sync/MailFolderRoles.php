<?php

declare(strict_types=1);

namespace App\Services\Mail\Sync;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Services\Imap\ImapFolderRoles;
use App\Services\Mail\Index\MailChangeLog;
use App\Services\Mail\Write\MailSentCopy;

/**
 * Which folder has which role (#401): the folder a person chose for a role,
 * else what the server's SPECIAL-USE flags and the folder names say
 * ({@see ImapFolderRoles}). INBOX is always the inbox. A folder has at most
 * one role, and a role at most one folder: a chosen folder takes the role
 * from the detected one.
 *
 * The choices are kept by IMAP folder name on the account, so they survive a
 * resync and follow every device and Team member. A choice for a folder that
 * is gone is ignored until the folder is back.
 */
final class MailFolderRoles
{
    /** The roles a person can choose a folder for. */
    public const CHOOSABLE = [ImapFolderRoles::SENT, ImapFolderRoles::DRAFTS, ImapFolderRoles::TRASH, ImapFolderRoles::JUNK, ImapFolderRoles::ARCHIVE];

    public function __construct(private readonly MailChangeLog $log) {}

    /** @return array<string, string> role => IMAP folder name */
    public static function chosen(MailAccount $account): array
    {
        $decoded = json_decode((string) ($account->folder_roles ?? ''), true);
        if (! is_array($decoded)) {
            return [];
        }
        $chosen = [];
        foreach ($decoded as $role => $name) {
            if (in_array($role, self::CHOOSABLE, true) && is_string($name) && $name !== '') {
                $chosen[$role] = $name;
            }
        }

        return $chosen;
    }

    /**
     * The role of each folder.
     *
     * @param  array<string, ?string>  $detected  IMAP folder name => detected role
     * @param  array<string, string>  $chosen  role => IMAP folder name
     * @return array<string, ?string> IMAP folder name => role
     */
    public static function resolve(array $detected, array $chosen): array
    {
        $roles = array_fill_keys(array_map('strval', array_keys($detected)), null);
        $taken = [];
        foreach (array_keys($roles) as $name) {
            if (strcasecmp($name, 'INBOX') === 0) {
                $roles[$name] = ImapFolderRoles::INBOX;
                $taken[ImapFolderRoles::INBOX] = true;
            }
        }
        foreach ($chosen as $role => $name) {
            if (array_key_exists($name, $roles) && $roles[$name] === null && ! isset($taken[$role])) {
                $roles[$name] = $role;
                $taken[$role] = true;
            }
        }
        foreach ($detected as $name => $role) {
            $name = (string) $name;
            if ($role !== null && $roles[$name] === null && ! isset($taken[$role]) && ! in_array($name, $chosen, true)) {
                $roles[$name] = $role;
                $taken[$role] = true;
            }
        }

        return $roles;
    }

    /**
     * Choose $mailbox for $role, or with $role null give it back to what the
     * server says. Stored mailboxes take their new roles at once, with no IMAP
     * round trip; a new folder for Sent asks afresh whether the provider files
     * its own copy there ({@see MailSentCopy}).
     */
    public function choose(MailAccount $account, MailMailbox $mailbox, ?string $role): void
    {
        $chosen = array_filter(self::chosen($account), static fn (string $name): bool => $name !== $mailbox->imap_name);
        if ($role !== null) {
            $chosen[$role] = $mailbox->imap_name;
        }
        ksort($chosen);
        $sentBefore = $this->sentMailboxId($account);
        $account->folder_roles = $chosen === [] ? null : json_encode($chosen, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
        $account->save();
        $this->apply($account);
        if ($this->sentMailboxId($account) !== $sentBefore) {
            $account->sent_copy = MailAccount::SENT_COPY_UNKNOWN;
            $account->save();
        }
    }

    /** A chosen folder under a renamed one keeps its role under the new name. */
    public static function renamed(MailAccount $account, string $old, string $new, string $delimiter): void
    {
        $chosen = self::chosen($account);
        foreach ($chosen as $role => $name) {
            if ($name === $old || ($delimiter !== '' && str_starts_with($name, $old.$delimiter))) {
                $chosen[$role] = $new.substr($name, strlen($old));
            }
        }
        $account->folder_roles = $chosen === [] ? null : json_encode($chosen, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
        if ($account->isDirty('folder_roles')) {
            $account->save();
        }
    }

    /** Puts the resolved roles on the stored mailboxes; true when one changed. */
    public function apply(MailAccount $account): bool
    {
        $mailboxes = MailMailbox::query()->where('account_id', $account->id)->orderBy('sort_order')->orderBy('id')->get();
        $detected = [];
        foreach ($mailboxes as $mailbox) {
            $detected[(string) $mailbox->imap_name] = $mailbox->detected_role;
        }
        $roles = self::resolve($detected, self::chosen($account));
        $changed = false;
        foreach ($mailboxes as $mailbox) {
            $mailbox->role = $roles[(string) $mailbox->imap_name] ?? null;
            if ($mailbox->isDirty('role')) {
                $mailbox->save();
                $this->log->record($account, MailChangeLog::MAILBOX, $mailbox->id, MailChangeLog::UPDATED);
                $changed = true;
            }
        }

        return $changed;
    }

    private function sentMailboxId(MailAccount $account): ?int
    {
        $id = MailMailbox::query()->where('account_id', $account->id)->where('role', ImapFolderRoles::SENT)->value('id');

        return $id === null ? null : (int) $id;
    }
}
