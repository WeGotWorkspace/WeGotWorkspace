<?php

declare(strict_types=1);

namespace App\Services\Imap;

/**
 * IMAP4rev1 (RFC 3501) client over a plain stream socket, with the
 * extensions Mail syncs with: CONDSTORE and QRESYNC (RFC 7162), UIDPLUS
 * (RFC 4315), MOVE (RFC 6851), SPECIAL-USE (RFC 6154), NAMESPACE (RFC 2342)
 * and ENABLE (RFC 5161).
 *
 * Inbound iMIP uses only the read side: EXAMINE, LIST, UID SEARCH and
 * BODY.PEEK fetches, so nothing in its mailbox changes. Every response is
 * read within the byte caps of {@see ImapConnection}.
 */
final class ImapClient
{
    /** Most folders listed; a mailbox with more lists the first ones the server sends. */
    public const MAX_FOLDERS = 500;

    /**
     * Header fields fetched per message for iMIP. `DKIM-SIGNATURE` tells
     * whether a DKIM check is worth downloading the whole message for.
     */
    public const HEADER_FIELDS = ['FROM', 'SENDER', 'MESSAGE-ID', 'AUTHENTICATION-RESULTS', 'DKIM-SIGNATURE'];

    /** Most header fields one metadata fetch may ask for. */
    public const MAX_HEADER_FIELDS = 32;

    /** Largest message APPEND sends. */
    public const MAX_APPEND_BYTES = 52_428_800;

    public const FLAGS_ADD = '+';

    public const FLAGS_REMOVE = '-';

    public const FLAGS_REPLACE = '';

    private const FLAG_PATTERN = '/^\\\\?[^\x00-\x20\x7f-\xff(){%*"\\\\\]]{1,128}$/';

    private readonly ImapConnection $connection;

    /** @var array<string, true> extensions the server confirmed with `* ENABLED` */
    private array $enabled = [];

    /** Whether a folder is open (ENABLE is only allowed before that, RFC 5161 3.1). */
    private bool $folderOpen = false;

    /**
     * Whether the open folder reported HIGHESTMODSEQ. A folder that answers
     * `[NOMODSEQ]` must not be asked for MODSEQ or CHANGEDSINCE: the server
     * rejects such a FETCH with BAD (RFC 7162 3.1.2.2).
     */
    private bool $folderHasModSeq = false;

    public function __construct(ImapTransport $transport)
    {
        $this->connection = new ImapConnection($transport);
    }

    /** Connect, upgrade to TLS when asked, and log in. */
    public function connect(ImapEndpoint $endpoint, string $login, string $password): void
    {
        $this->enabled = [];
        $this->folderOpen = false;
        $this->folderHasModSeq = false;
        $this->connection->connect($endpoint, $login, $password);
    }

    /**
     * Capabilities after login, upper-case. A server may list `LOGINDISABLED`
     * here once the session is authenticated (Cyrus does); that is not a
     * refusal of the login that already worked.
     *
     * @return list<string>
     */
    public function capabilities(): array
    {
        return $this->connection->capabilities();
    }

    public function hasCapability(string $name): bool
    {
        return $this->connection->hasCapability($name);
    }

    /**
     * ENABLE (RFC 5161) the $extensions the server offers; nothing is sent
     * when it offers none of them or has no ENABLE. Call it before the first
     * SELECT: ENABLE is only valid in the authenticated state.
     *
     * @param  list<string>  $extensions
     * @return list<string> the extensions now enabled, upper-case
     */
    public function enable(array $extensions): array
    {
        $wanted = array_values(array_filter(
            array_unique(array_map('strtoupper', $extensions)),
            fn (string $name): bool => preg_match('/^[A-Z0-9=\-]+$/', $name) === 1 && $this->hasCapability($name),
        ));
        if ($wanted === [] || ! $this->hasCapability('ENABLE')) {
            return [];
        }
        if ($this->folderOpen) {
            throw new ImapException(ImapException::PROTOCOL_ERROR, 'ENABLE must come before a folder is opened.');
        }
        $response = $this->connection->command('ENABLE '.implode(' ', $wanted), ImapException::PROTOCOL_ERROR);
        foreach ($response->untagged as $line) {
            if (preg_match('/^\* ENABLED\b(.*)$/i', $line, $match) !== 1) {
                continue;
            }
            foreach (preg_split('/\s+/', trim($match[1])) ?: [] as $name) {
                if (in_array(strtoupper($name), $wanted, true)) {
                    $this->enabled[strtoupper($name)] = true;
                }
            }
        }

        return array_values(array_intersect($wanted, array_keys($this->enabled)));
    }

    /** ENABLE QRESYNC when offered (it implies CONDSTORE). True when it is on. */
    public function enableQresync(): bool
    {
        return in_array('QRESYNC', $this->enable(['QRESYNC']), true);
    }

    public function isEnabled(string $extension): bool
    {
        return isset($this->enabled[strtoupper($extension)]);
    }

    /**
     * Open a folder read-only for iMIP. No CONDSTORE parameter, so this
     * never needs the post-login capability list.
     *
     * @return array{uidvalidity: int, uidnext: int|null, exists: int}
     */
    public function examine(string $folder): array
    {
        $status = $this->openFolder('EXAMINE', $folder, false);

        return ['uidvalidity' => $status->uidValidity, 'uidnext' => $status->uidNext, 'exists' => $status->exists];
    }

    /**
     * SELECT (or EXAMINE when $readOnly) with CONDSTORE when the server
     * offers it, so HIGHESTMODSEQ comes back for flag sync.
     */
    public function select(string $folder, bool $readOnly = false): ImapMailboxStatus
    {
        $condStore = $this->hasCapability('CONDSTORE') || $this->hasCapability('QRESYNC');

        return $this->openFolder($readOnly ? 'EXAMINE' : 'SELECT', $folder, $condStore);
    }

    /**
     * The folders that can be opened, names decoded to UTF-8, INBOX first and
     * the rest sorted, each with its role ({@see ImapFolderRoles}). With
     * $specialUse and a server that offers SPECIAL-USE, LIST asks for the
     * special-use flags explicitly (`RETURN (SPECIAL-USE)`); without it a
     * plain LIST, which is what iMIP sends.
     *
     * @return list<ImapFolder>
     */
    public function folders(bool $specialUse = false): array
    {
        $command = $specialUse && $this->hasCapability('SPECIAL-USE') ? 'LIST "" "*" RETURN (SPECIAL-USE)' : 'LIST "" "*"';
        $folders = [];
        foreach ($this->connection->command($command, ImapException::PROTOCOL_ERROR)->untagged as $line) {
            if (preg_match('/^\* LIST /i', $line) !== 1) {
                continue;
            }
            // `LIST (flags) delimiter name`
            $parsed = ImapResponseParser::parse(substr($line, 2));
            $flags = $parsed[1] ?? null;
            $delimiter = $parsed[2] ?? null;
            $name = $parsed[3] ?? null;
            if (! is_array($flags) || ! is_string($name) || $name === '') {
                continue;
            }
            $flags = array_values(array_map(static fn (mixed $flag): string => is_string($flag) ? strtolower($flag) : '', $flags));
            if (in_array('\\noselect', $flags, true) || in_array('\\nonexistent', $flags, true)) {
                continue;
            }
            $folder = ImapMailboxName::decode($name);
            if ($folder === null) {
                continue;
            }
            $folder = strcasecmp($folder, 'INBOX') === 0 ? 'INBOX' : $folder;
            $folders[$folder] = new ImapFolder($folder, is_string($delimiter) ? $delimiter : null, $flags);
            if (count($folders) >= self::MAX_FOLDERS) {
                break;
            }
        }
        $inbox = $folders['INBOX'] ?? null;
        unset($folders['INBOX']);
        uksort($folders, 'strnatcasecmp');

        return ImapFolderRoles::assign($inbox !== null ? [$inbox, ...array_values($folders)] : array_values($folders));
    }

    /**
     * NAMESPACE (RFC 2342). Without the extension, or with a reply that does
     * not parse, one personal root namespace with the delimiter of
     * `LIST "" ""`.
     */
    public function namespaces(): ImapNamespaces
    {
        if ($this->hasCapability('NAMESPACE')) {
            foreach ($this->connection->command('NAMESPACE', ImapException::PROTOCOL_ERROR)->untagged as $line) {
                if (preg_match('/^\* NAMESPACE (.*)$/is', $line, $match) === 1) {
                    $parsed = ImapNamespaces::parse($match[1]);
                    if ($parsed !== null) {
                        return $parsed;
                    }
                }
            }
        }
        $delimiter = null;
        foreach ($this->connection->command('LIST "" ""', ImapException::PROTOCOL_ERROR)->untagged as $line) {
            $parsed = preg_match('/^\* LIST /i', $line) === 1 ? ImapResponseParser::parse(substr($line, 2)) : [];
            if (is_string($parsed[2] ?? null) && strlen($parsed[2]) === 1) {
                $delimiter = $parsed[2];
            }
        }

        return new ImapNamespaces([new ImapNamespace('', $delimiter)]);
    }

    /** Highest UID in the examined folder, 0 when it is empty. */
    public function highestUid(int $exists, ?int $uidNext): int
    {
        if ($exists === 0) {
            return 0;
        }
        if ($uidNext !== null && $uidNext > 0) {
            return $uidNext - 1;
        }
        $highest = 0;
        foreach ($this->connection->command('UID FETCH * (UID)', ImapException::PROTOCOL_ERROR)->untagged as $line) {
            if (preg_match('/^\* \d+ FETCH \(.*\bUID (\d+)/i', $line, $match) === 1) {
                $highest = max($highest, (int) $match[1]);
            }
        }

        return $highest;
    }

    /**
     * UIDs above $afterUid, ascending.
     *
     * @return list<int>
     */
    public function uidsAfter(int $afterUid): array
    {
        $uids = [];
        foreach ($this->connection->command('UID SEARCH UID '.($afterUid + 1).':*', ImapException::PROTOCOL_ERROR)->untagged as $line) {
            if (preg_match('/^\* SEARCH\b(.*)$/i', $line, $match) !== 1) {
                continue;
            }
            foreach (preg_split('/\s+/', trim($match[1])) ?: [] as $uid) {
                if (ctype_digit($uid) && (int) $uid > $afterUid) {
                    $uids[(int) $uid] = true;
                }
            }
        }
        $list = array_keys($uids);
        sort($list);

        return $list;
    }

    /**
     * Size, structure and the iMIP header fields for each UID.
     *
     * @param  list<int>  $uids
     * @return array<int, ImapMessageSummary>
     */
    public function summaries(array $uids): array
    {
        if ($uids === []) {
            return [];
        }
        $headerItem = 'BODY.PEEK[HEADER.FIELDS ('.implode(' ', self::HEADER_FIELDS).')]';
        $response = $this->connection->command(
            'UID FETCH '.implode(',', $uids).' (UID RFC822.SIZE BODYSTRUCTURE '.$headerItem.')',
            ImapException::PROTOCOL_ERROR,
        );
        $out = [];
        foreach (ImapFetchResponse::items($response->untagged) as $items) {
            $uid = ImapFetchResponse::uid($items);
            if ($uid === null) {
                continue;
            }
            $headers = '';
            foreach ($items as $key => $value) {
                if (str_starts_with($key, 'BODY[HEADER.FIELDS') && is_string($value)) {
                    $headers = $value;
                }
            }
            $structure = $items['BODYSTRUCTURE'] ?? null;
            $out[$uid] = new ImapMessageSummary(
                uid: $uid,
                size: isset($items['RFC822.SIZE']) && is_string($items['RFC822.SIZE']) ? (int) $items['RFC822.SIZE'] : 0,
                headers: MailHeaders::parse($headers),
                calendarPart: is_array($structure) ? ImapBodyStructure::calendarPart($structure) : null,
            );
        }

        return $out;
    }

    /**
     * Flags, internal date, size, mod-sequence and the asked header fields
     * of the messages in $uidSet (`1:*` for all). With $changedSince only
     * messages whose mod-sequence is higher (CONDSTORE); with $vanished as
     * well, the UIDs expunged since then (QRESYNC must be enabled).
     * MODSEQ is asked only when the open folder reported HIGHESTMODSEQ;
     * $changedSince on a folder without mod-sequences is refused before
     * anything is sent.
     *
     * @param  list<string>  $headerFields  e.g. `['MESSAGE-ID', 'REFERENCES']`; empty fetches no headers
     */
    public function fetchMeta(string $uidSet, array $headerFields = [], ?int $changedSince = null, bool $vanished = false): ImapFetchResult
    {
        $items = ['UID', 'FLAGS', 'INTERNALDATE', 'RFC822.SIZE'];
        if ($changedSince !== null && ! $this->folderHasModSeq) {
            throw new ImapException(ImapException::PROTOCOL_ERROR, 'This folder has no mod-sequences, so CHANGEDSINCE cannot be used.');
        }
        if ($vanished && $changedSince === null) {
            throw new ImapException(ImapException::PROTOCOL_ERROR, 'VANISHED needs CHANGEDSINCE.');
        }
        if ($this->folderHasModSeq) {
            $items[] = 'MODSEQ';
        }
        if ($headerFields !== []) {
            $items[] = 'BODY.PEEK[HEADER.FIELDS ('.implode(' ', $this->checkedHeaderFields($headerFields)).')]';
        }
        $command = 'UID FETCH '.ImapUidSet::check($uidSet).' ('.implode(' ', $items).')';
        if ($changedSince !== null) {
            if ($changedSince < 0) {
                throw new ImapException(ImapException::PROTOCOL_ERROR, 'A mod-sequence cannot be negative.');
            }
            if ($vanished && ! $this->isEnabled('QRESYNC')) {
                throw new ImapException(ImapException::PROTOCOL_ERROR, 'VANISHED needs QRESYNC enabled.');
            }
            $command .= ' (CHANGEDSINCE '.$changedSince.($vanished ? ' VANISHED' : '').')';
        }
        $response = $this->connection->command($command, ImapException::PROTOCOL_ERROR);
        $messages = [];
        foreach (ImapFetchResponse::items($response->untagged) as $fetched) {
            $meta = ImapFetchResponse::meta($fetched, $headerFields !== []);
            if ($meta !== null) {
                $messages[$meta->uid] = $meta;
            }
        }

        return new ImapFetchResult($messages, $vanished ? $this->vanished($response) : []);
    }

    /** The raw (still transfer-encoded) bytes of one body section. */
    public function section(int $uid, string $section): ?string
    {
        if (preg_match('/^\d+(\.\d+)*$/', $section) !== 1) {
            throw new ImapException(ImapException::PROTOCOL_ERROR, 'Invalid body section.');
        }
        $response = $this->connection->command('UID FETCH '.$uid.' (UID BODY.PEEK['.$section.'])', ImapException::PROTOCOL_ERROR);
        foreach (ImapFetchResponse::items($response->untagged) as $items) {
            if (($items['UID'] ?? null) !== (string) $uid) {
                continue;
            }
            $value = $items['BODY['.$section.']'] ?? null;

            return is_string($value) ? $value : null;
        }

        return null;
    }

    /**
     * The whole message as stored (header and body), for a DKIM check. The
     * caller checks RFC822.SIZE first; the literal cap still applies.
     */
    public function message(int $uid): ?string
    {
        $response = $this->connection->command('UID FETCH '.$uid.' (UID BODY.PEEK[])', ImapException::PROTOCOL_ERROR);
        foreach (ImapFetchResponse::items($response->untagged) as $items) {
            if (($items['UID'] ?? null) !== (string) $uid) {
                continue;
            }
            $value = $items['BODY[]'] ?? null;

            return is_string($value) ? $value : null;
        }

        return null;
    }

    /**
     * The whole message as stored, up to $maxBytes (Mail bodies, chunk E).
     * The caller checks RFC822.SIZE first.
     */
    public function largeMessage(int $uid, int $maxBytes): ?string
    {
        return $this->connection->withLimits($maxBytes, $maxBytes + 65_536, function () use ($uid): ?string {
            return $this->message($uid);
        });
    }

    /**
     * UID SEARCH with a fixed criteria string (`ALL`, `UNSEEN`, `UID 1:500`).
     * Criteria come from code, never from a caller: only atoms are allowed.
     *
     * @return list<int>
     */
    public function searchUids(string $criteria): array
    {
        if (preg_match('/^[A-Z0-9 :*,\\$.-]+$/i', $criteria) !== 1) {
            throw new ImapException(ImapException::PROTOCOL_ERROR, 'Invalid search criteria.');
        }

        return $this->uidSearch($criteria);
    }

    /**
     * UID SEARCH HEADER: the messages whose header field contains this value. Field and value
     * come from code (a Message-ID the server made or indexed), never from a caller as typed.
     *
     * @return list<int>
     */
    public function searchHeaderUids(string $field, string $value): array
    {
        if (preg_match('/^[A-Za-z-]{1,40}$/', $field) !== 1 || preg_match('/^[\x21-\x7e]{1,255}$/', $value) !== 1
            || str_contains($value, '"') || str_contains($value, '\\')) {
            throw new ImapException(ImapException::PROTOCOL_ERROR, 'Invalid search criteria.');
        }

        return $this->uidSearch('HEADER '.$field.' "'.$value.'"');
    }

    /**
     * UID SEARCH TEXT: the messages whose headers or body contain $text, as the provider's own
     * search finds it (what a user typed). Sent as a literal, so quotes, backslashes and 8-bit
     * text need no escaping; CHARSET UTF-8 only when the text is not plain ASCII.
     *
     * @return list<int>
     */
    public function searchTextUids(string $text): array
    {
        if ($text === '' || strlen($text) > 512 || preg_match('/[\x00\r\n]/', $text) === 1 || ! mb_check_encoding($text, 'UTF-8')) {
            throw new ImapException(ImapException::PROTOCOL_ERROR, 'Invalid search text.');
        }
        $command = preg_match('/[\x80-\xff]/', $text) === 1 ? 'UID SEARCH CHARSET UTF-8 TEXT' : 'UID SEARCH TEXT';

        return self::searchResult($this->connection->commandWithLiteral($command, $text, ImapException::PROTOCOL_ERROR));
    }

    /**
     * UID SEARCH with criteria already checked by the caller: the UIDs, ascending, once each.
     *
     * @return list<int>
     */
    private function uidSearch(string $criteria): array
    {
        return self::searchResult($this->connection->command('UID SEARCH '.$criteria, ImapException::PROTOCOL_ERROR));
    }

    /** @return list<int> the UIDs of `* SEARCH` lines, ascending, once each */
    private static function searchResult(ImapResponse $response): array
    {
        $uids = [];
        foreach ($response->untagged as $line) {
            if (preg_match('/^\* SEARCH\b(.*)$/i', $line, $match) !== 1) {
                continue;
            }
            foreach (preg_split('/\s+/', trim($match[1])) ?: [] as $uid) {
                if (ctype_digit($uid) && (int) $uid > 0) {
                    $uids[(int) $uid] = true;
                }
            }
        }
        $list = array_keys($uids);
        sort($list);

        return $list;
    }

    /**
     * The first $bytes of each message's body text (`BODY.PEEK[TEXT]<0.n>`),
     * still MIME-encoded, for previews.
     *
     * @param  list<int>  $uids
     * @return array<int, string>
     */
    public function textHeads(array $uids, int $bytes = 4096): array
    {
        if ($uids === []) {
            return [];
        }
        $response = $this->connection->command(
            'UID FETCH '.ImapUidSet::check(implode(',', $uids)).' (UID BODY.PEEK[TEXT]<0.'.max(1, min($bytes, 65_536)).'>)',
            ImapException::PROTOCOL_ERROR,
        );
        $out = [];
        foreach (ImapFetchResponse::items($response->untagged) as $items) {
            $uid = ImapFetchResponse::uid($items);
            $value = $items['BODY[TEXT]'] ?? null;
            if ($uid !== null && is_string($value)) {
                $out[$uid] = $value;
            }
        }

        return $out;
    }

    /**
     * UID STORE with `.SILENT`, so the server sends no FETCH back.
     * $operation is {@see FLAGS_ADD}, {@see FLAGS_REMOVE} or {@see FLAGS_REPLACE}.
     *
     * @param  list<string>  $flags
     */
    public function store(string $uidSet, string $operation, array $flags): void
    {
        if (! in_array($operation, [self::FLAGS_ADD, self::FLAGS_REMOVE, self::FLAGS_REPLACE], true)) {
            throw new ImapException(ImapException::PROTOCOL_ERROR, 'Unknown flag operation.');
        }
        $this->connection->command(
            'UID STORE '.ImapUidSet::check($uidSet).' '.$operation.'FLAGS.SILENT ('.implode(' ', $this->checkedFlags($flags)).')',
            ImapException::COMMAND_FAILED,
        );
    }

    /** UID COPY to $target; the new UIDs when the server reports COPYUID. */
    public function copy(string $uidSet, string $target): ?ImapCopyUid
    {
        $response = $this->connection->command(
            'UID COPY '.ImapUidSet::check($uidSet).' '.ImapMailboxName::quoted($target),
            ImapException::COMMAND_FAILED,
        );

        return ImapCopyUid::from($response);
    }

    /**
     * Move to $target: UID MOVE when offered, else COPY, STORE `\Deleted`
     * and UID EXPUNGE (UIDPLUS). Without UIDPLUS the source copies stay
     * marked `\Deleted` and nothing is expunged: a plain EXPUNGE would also
     * remove messages another client marked `\Deleted` but kept.
     */
    public function move(string $uidSet, string $target): ?ImapCopyUid
    {
        $uidSet = ImapUidSet::check($uidSet);
        if ($this->hasCapability('MOVE')) {
            $response = $this->connection->command(
                'UID MOVE '.$uidSet.' '.ImapMailboxName::quoted($target),
                ImapException::COMMAND_FAILED,
            );

            return ImapCopyUid::from($response);
        }
        $copied = $this->copy($uidSet, $target);
        $this->store($uidSet, self::FLAGS_ADD, ['\\Deleted']);
        if ($this->hasCapability('UIDPLUS')) {
            $this->expunge($uidSet);
        }

        return $copied;
    }

    /**
     * Remove the `\Deleted` messages in $uidSet: UID EXPUNGE with UIDPLUS,
     * else a plain EXPUNGE of every `\Deleted` message in the folder.
     */
    public function expunge(string $uidSet): void
    {
        $command = $this->hasCapability('UIDPLUS') ? 'UID EXPUNGE '.ImapUidSet::check($uidSet) : 'EXPUNGE';
        $this->connection->command($command, ImapException::COMMAND_FAILED);
    }

    /**
     * APPEND a whole RFC 5322 message to $folder with $flags (for example
     * `\Seen` for a Sent copy, `\Draft` for a draft). The new UID when the
     * server reports APPENDUID.
     *
     * @param  list<string>  $flags
     */
    public function append(string $folder, string $message, array $flags = [], ?\DateTimeInterface $internalDate = null): ?ImapAppendUid
    {
        if ($message === '' || strlen($message) > self::MAX_APPEND_BYTES) {
            throw new ImapException(ImapException::PROTOCOL_ERROR, 'The message is empty or too large to append.');
        }
        $command = 'APPEND '.ImapMailboxName::quoted($folder).' ('.implode(' ', $this->checkedFlags($flags)).')';
        if ($internalDate !== null) {
            $command .= ' "'.$internalDate->format('d-M-Y H:i:s O').'"';
        }

        return ImapAppendUid::from($this->connection->commandWithLiteral($command, $message, ImapException::COMMAND_FAILED));
    }

    /**
     * CREATE the folder with this full name. Use {@see namespaces()} to put
     * it under the personal prefix: some servers refuse top-level folders.
     */
    public function createFolder(string $name): void
    {
        $this->connection->command('CREATE '.ImapMailboxName::quoted($name), ImapException::COMMAND_FAILED);
    }

    public function renameFolder(string $from, string $to): void
    {
        $this->connection->command(
            'RENAME '.ImapMailboxName::quoted($from).' '.ImapMailboxName::quoted($to),
            ImapException::COMMAND_FAILED,
        );
    }

    /**
     * STATUS (RFC 3501 6.3.10): how many messages a folder holds and how many are unseen,
     * without opening it.
     *
     * @return array{messages: int, unseen: int}
     */
    public function status(string $folder): array
    {
        $response = $this->connection->command(
            'STATUS '.ImapMailboxName::quoted($folder).' (MESSAGES UNSEEN)',
            ImapException::FOLDER_MISSING,
        );
        $out = ['messages' => 0, 'unseen' => 0];
        foreach ($response->untagged as $line) {
            if (preg_match('/^\* STATUS .*\(([^()]*)\)\s*$/i', $line, $match) !== 1) {
                continue;
            }
            if (preg_match('/MESSAGES (\d{1,10})/i', $match[1], $m) === 1) {
                $out['messages'] = (int) $m[1];
            }
            if (preg_match('/UNSEEN (\d{1,10})/i', $match[1], $m) === 1) {
                $out['unseen'] = (int) $m[1];
            }
        }

        return $out;
    }

    /**
     * Leave the selected folder: some servers (Dovecot among them) end the session when the
     * selected folder is deleted. UNSELECT (RFC 3691) where offered, else EXAMINE INBOX.
     */
    public function unselect(): void
    {
        if ($this->hasCapability('UNSELECT')) {
            $this->connection->command('UNSELECT', ImapException::PROTOCOL_ERROR);

            return;
        }
        $this->select('INBOX', true);
    }

    public function deleteFolder(string $name): void
    {
        $this->connection->command('DELETE '.ImapMailboxName::quoted($name), ImapException::COMMAND_FAILED);
    }

    public function logout(): void
    {
        $this->connection->logout();
    }

    public function close(): void
    {
        $this->connection->close();
    }

    private function openFolder(string $verb, string $folder, bool $condStore): ImapMailboxStatus
    {
        // A failed SELECT leaves no folder open (RFC 3501 6.3.1).
        $this->folderOpen = false;
        $this->folderHasModSeq = false;
        $response = $this->connection->command(
            $verb.' '.ImapMailboxName::quoted($folder).($condStore ? ' (CONDSTORE)' : ''),
            ImapException::FOLDER_MISSING,
        );
        $uidValidity = null;
        $uidNext = null;
        $exists = 0;
        $highestModSeq = null;
        foreach ($response->untagged as $line) {
            if (preg_match('/^\* OK \[UIDVALIDITY (\d{1,10})\]/i', $line, $match) === 1) {
                $uidValidity = (int) $match[1];
            } elseif (preg_match('/^\* OK \[UIDNEXT (\d{1,10})\]/i', $line, $match) === 1) {
                $uidNext = (int) $match[1];
            } elseif (preg_match('/^\* OK \[HIGHESTMODSEQ (\d{1,19})\]/i', $line, $match) === 1) {
                $highestModSeq = (int) $match[1];
            } elseif (preg_match('/^\* (\d{1,10}) EXISTS/i', $line, $match) === 1) {
                $exists = (int) $match[1];
            }
        }
        if ($uidValidity === null) {
            throw new ImapException(ImapException::PROTOCOL_ERROR, 'The mail server did not report UIDVALIDITY.');
        }
        $this->folderOpen = true;
        $this->folderHasModSeq = $highestModSeq !== null;

        return new ImapMailboxStatus(
            uidValidity: $uidValidity,
            uidNext: $uidNext,
            exists: $exists,
            highestModSeq: $highestModSeq,
            readOnly: $verb === 'EXAMINE' || ImapResponse::codeName($response->tagged) === 'READ-ONLY',
        );
    }

    /**
     * UIDs from `* VANISHED (EARLIER) set` lines.
     *
     * @return list<int>
     */
    private function vanished(ImapResponse $response): array
    {
        $uids = [];
        foreach ($response->untagged as $line) {
            if (preg_match('/^\* VANISHED \(EARLIER\) (\S+)$/i', $line, $match) !== 1) {
                continue;
            }
            $expanded = ImapUidSet::expand($match[1], ImapUidSet::MAX_EXPANDED - count($uids));
            if ($expanded === null) {
                throw new ImapException(ImapException::PROTOCOL_ERROR, 'The mail server reported too many or invalid vanished UIDs.');
            }
            array_push($uids, ...$expanded);
        }
        $uids = array_values(array_unique($uids));
        sort($uids);

        return $uids;
    }

    /**
     * @param  list<string>  $flags
     * @return list<string>
     */
    private function checkedFlags(array $flags): array
    {
        foreach ($flags as $flag) {
            if (preg_match(self::FLAG_PATTERN, $flag) !== 1) {
                throw new ImapException(ImapException::PROTOCOL_ERROR, 'Invalid message flag.');
            }
        }

        return array_values(array_unique($flags));
    }

    /**
     * @param  list<string>  $fields
     * @return list<string>
     */
    private function checkedHeaderFields(array $fields): array
    {
        $fields = array_values(array_unique(array_map('strtoupper', $fields)));
        if (count($fields) > self::MAX_HEADER_FIELDS) {
            throw new ImapException(ImapException::PROTOCOL_ERROR, 'Too many header fields.');
        }
        foreach ($fields as $field) {
            if (preg_match('/^[A-Z0-9\-]{1,76}$/', $field) !== 1) {
                throw new ImapException(ImapException::PROTOCOL_ERROR, 'Invalid header field name.');
            }
        }

        return $fields;
    }
}
