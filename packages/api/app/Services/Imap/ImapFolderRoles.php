<?php

declare(strict_types=1);

namespace App\Services\Imap;

/**
 * Folder roles (the JMAP Mailbox roles, RFC 8621 2) from SPECIAL-USE flags
 * (RFC 6154), else from the folder name. Some servers advertise SPECIAL-USE
 * but set no flags (a Cyrus host in the 2026-12-22 spike), so the name
 * fallback runs whenever no folder carries the flag for a role.
 *
 * The name fallback only looks at top-level folders and folders directly
 * under INBOX (`INBOX.Sent` on Cyrus): `Clients/Archive` is a user folder,
 * not the archive. One folder per role; a flag beats a name, and among
 * names the first in list order wins.
 */
final class ImapFolderRoles
{
    public const INBOX = 'inbox';

    public const SENT = 'sent';

    public const DRAFTS = 'drafts';

    public const TRASH = 'trash';

    public const JUNK = 'junk';

    public const ARCHIVE = 'archive';

    private const FLAGS = [
        '\\sent' => self::SENT,
        '\\drafts' => self::DRAFTS,
        '\\trash' => self::TRASH,
        '\\junk' => self::JUNK,
        '\\archive' => self::ARCHIVE,
        '\\all' => 'all',
        '\\flagged' => 'flagged',
        '\\important' => 'important',
    ];

    /** Lower-case names per role: English as common providers use them, and Dutch. */
    private const NAMES = [
        self::SENT => ['sent', 'sent items', 'sent messages', 'sent mail', 'verzonden', 'verzonden items', 'verzonden berichten'],
        self::DRAFTS => ['drafts', 'draft', 'concepten', 'concept'],
        self::TRASH => ['trash', 'deleted items', 'deleted messages', 'bin', 'prullenbak', 'verwijderd', 'verwijderde items', 'verwijderde berichten'],
        self::JUNK => ['junk', 'spam', 'junk e-mail', 'junk email', 'bulk mail', 'ongewenst', 'ongewenste e-mail', 'ongewenste mail'],
        self::ARCHIVE => ['archive', 'archives', 'archief'],
    ];

    /**
     * The same folders with `role` set.
     *
     * @param  list<ImapFolder>  $folders
     * @return list<ImapFolder>
     */
    public static function assign(array $folders): array
    {
        $roles = [];
        $taken = [];
        foreach ($folders as $index => $folder) {
            $role = strcasecmp($folder->name, 'INBOX') === 0 ? self::INBOX : self::fromFlags($folder->flags);
            if ($role !== null && ! isset($taken[$role])) {
                $roles[$index] = $role;
                $taken[$role] = true;
            }
        }
        foreach ($folders as $index => $folder) {
            if (isset($roles[$index])) {
                continue;
            }
            $role = self::fromName($folder);
            if ($role !== null && ! isset($taken[$role])) {
                $roles[$index] = $role;
                $taken[$role] = true;
            }
        }

        return array_map(
            static fn (int $index, ImapFolder $folder): ImapFolder => new ImapFolder($folder->name, $folder->delimiter, $folder->flags, $roles[$index] ?? null),
            array_keys($folders),
            $folders,
        );
    }

    /**
     * @param  list<string>  $flags  lower-case
     */
    public static function fromFlags(array $flags): ?string
    {
        foreach ($flags as $flag) {
            if (isset(self::FLAGS[$flag])) {
                return self::FLAGS[$flag];
            }
        }

        return null;
    }

    public static function fromName(ImapFolder $folder): ?string
    {
        $segments = $folder->delimiter === null || $folder->delimiter === ''
            ? [$folder->name]
            : explode($folder->delimiter, $folder->name);
        if (count($segments) === 2 && strcasecmp($segments[0], 'INBOX') === 0) {
            $segments = [$segments[1]];
        }
        if (count($segments) !== 1) {
            return null;
        }
        $name = mb_strtolower(trim($segments[0]), 'UTF-8');
        foreach (self::NAMES as $role => $names) {
            if (in_array($name, $names, true)) {
                return $role;
            }
        }

        return null;
    }
}
