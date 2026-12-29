<?php

declare(strict_types=1);

namespace Tests\Support;

use App\Services\Imap\ImapEndpoint;
use App\Services\Imap\ImapException;
use App\Services\Imap\ImapTransport;

/**
 * In-memory IMAP server behind {@see ImapTransport} for tests.
 *
 * Reads: LOGIN, STARTTLS, CAPABILITY, ENABLE, NAMESPACE, LIST, SELECT and
 * EXAMINE (with CONDSTORE), UID SEARCH, UID FETCH (with CHANGEDSINCE and
 * VANISHED) and LOGOUT. Writes: UID STORE, UID COPY, UID MOVE, UID EXPUNGE,
 * EXPUNGE, APPEND, CREATE, RENAME and DELETE.
 *
 * `$messages` is the main folder (`$folder`); other folders live in
 * `$folders`. Each message gives its size, header block, BODYSTRUCTURE text,
 * raw body sections, optionally the whole raw message (`BODY.PEEK[]`),
 * flags, internal date and mod-sequence. Every command the client sent is
 * in `$commands`; APPEND bodies are in `$appended`.
 *
 * @phpstan-type FakeMessage array{size?: int, headers?: string, structure?: string, sections?: array<string, string>, raw?: string, flags?: list<string>, internalDate?: string, modseq?: int}
 */
final class FakeImapServer implements ImapTransport
{
    /** @var list<string> */
    public array $commands = [];

    public int $opens = 0;

    public ?ImapEndpoint $endpoint = null;

    public bool $tls = false;

    /** How many body section fetches are answered with `* BYE` (a dropped connection). */
    public int $byeOnSections = 0;

    /** Capabilities in the greeting, before login (a client must not trust them). */
    public string $greetingCapabilities = 'IMAP4rev1 STARTTLS';

    /** Capabilities after login, answered to CAPABILITY. */
    public string $capabilities = 'IMAP4rev1';

    /** Put the post-login capabilities in the LOGIN reply's `[CAPABILITY ...]` code. */
    public bool $capabilitiesOnLogin = false;

    /** The NAMESPACE reply after `* NAMESPACE `. */
    public string $namespace = '(("" "/")) NIL NIL';

    /** When set, CREATE of a name outside this prefix is refused (`NO [CANNOT]`), as Cyrus does for top-level folders. */
    public ?string $createPrefix = null;

    /** The folder answers `[NOMODSEQ]`: no HIGHESTMODSEQ, and a FETCH with MODSEQ or CHANGEDSINCE gets BAD. */
    public bool $noModSeq = false;

    public int $highestModSeq = 100;

    /** Untagged lines sent before a `+` continuation, as a busy server may. */
    public string $beforeContinuation = '';

    /** @var array<string, array{uidValidity: int, messages: array<int, FakeMessage>}> folders other than `$folder` */
    public array $folders = [];

    /** @var list<int|string> UIDs or ranges of the main folder reported as `VANISHED (EARLIER)` */
    public array $vanished = [];

    /** @var list<array{folder: string, flags: string, message: string}> */
    public array $appended = [];

    private ?string $selected = null;

    private string $output = '';

    private string $pendingLiteralCommand = '';

    private int $pendingLiteralBytes = 0;

    private ?string $literal = null;

    /**
     * @param  array<int, FakeMessage>  $messages
     * @param  list<string>  $list  LIST replies after `* LIST `: `(flags) delimiter name`
     */
    public function __construct(
        public array $messages = [],
        public int $uidValidity = 1,
        public string $login = 'organizer@example.test',
        public string $password = 'secret',
        public string $folder = 'INBOX',
        public bool $sendUidNext = true,
        public array $list = ['(\\HasNoChildren) "/" "INBOX"'],
    ) {}

    public function open(ImapEndpoint $endpoint): void
    {
        $this->opens++;
        $this->endpoint = $endpoint;
        $this->tls = $endpoint->security === ImapEndpoint::SECURITY_SSL;
        $this->output = "* OK [CAPABILITY {$this->greetingCapabilities}] Fake ready\r\n";
    }

    public function startTls(): void
    {
        $this->tls = true;
    }

    public function write(string $bytes): void
    {
        if ($this->pendingLiteralBytes > 0) {
            $literal = substr($bytes, 0, $this->pendingLiteralBytes);
            $rest = substr($bytes, $this->pendingLiteralBytes);
            $this->pendingLiteralBytes = 0;
            if (preg_match('/^\S+ APPEND /i', $this->pendingLiteralCommand) === 1) {
                $this->literal = $literal;
                $bytes = rtrim($this->pendingLiteralCommand).$rest;
            } else {
                $bytes = $this->pendingLiteralCommand.'"'.addcslashes($literal, '"\\').'"'.$rest;
            }
            $this->pendingLiteralCommand = '';
        }
        if (preg_match('/^(.*)\{(\d+)\}\r\n$/s', $bytes, $match) === 1) {
            $this->pendingLiteralCommand = $match[1];
            $this->pendingLiteralBytes = (int) $match[2];
            $this->output .= $this->beforeContinuation."+ go ahead\r\n";

            return;
        }
        $line = rtrim($bytes, "\r\n");
        $this->commands[] = preg_replace('/^(\S+ LOGIN "[^"]*") .*/', '$1 "***"', $line) ?? $line;
        [$tag, $rest] = explode(' ', $line, 2) + [1 => ''];
        $this->output .= $this->handle($tag, $rest);
    }

    public function readLine(int $maxBytes): string
    {
        $end = strpos($this->output, "\n");
        if ($end === false) {
            throw new ImapException(ImapException::CONNECT_FAILED, 'Fake server has nothing to say.');
        }
        $line = substr($this->output, 0, $end + 1);
        $this->output = substr($this->output, $end + 1);

        return $line;
    }

    public function read(int $length): string
    {
        $chunk = substr($this->output, 0, $length);
        $this->output = substr($this->output, $length);

        return $chunk;
    }

    public function close(): void {}

    /** Commands without tags, for assertions. @return list<string> */
    public function verbs(): array
    {
        return array_map(static fn (string $line): string => (string) preg_replace('/^\S+ /', '', $line), $this->commands);
    }

    /** @return array<int, FakeMessage> */
    public function messagesIn(string $folder): array
    {
        return $folder === $this->folder ? $this->messages : ($this->folders[$folder]['messages'] ?? []);
    }

    private function has(string $capability): bool
    {
        return in_array(strtoupper($capability), explode(' ', strtoupper($this->capabilities)), true);
    }

    private function handle(string $tag, string $command): string
    {
        $upper = strtoupper($command);
        if (str_starts_with($upper, 'STARTTLS')) {
            return $tag." OK Begin TLS\r\n";
        }
        if (str_starts_with($upper, 'LOGIN ')) {
            return $this->loginReply($tag, $command);
        }
        if ($upper === 'CAPABILITY') {
            return "* CAPABILITY {$this->capabilities}\r\n{$tag} OK Capability completed\r\n";
        }
        if (str_starts_with($upper, 'ENABLE ')) {
            $enabled = array_filter(explode(' ', substr($upper, 7)), fn (string $name): bool => $this->has($name));

            return '* ENABLED'.($enabled === [] ? '' : ' '.implode(' ', $enabled))."\r\n{$tag} OK Enabled\r\n";
        }
        if ($upper === 'NAMESPACE') {
            return "* NAMESPACE {$this->namespace}\r\n{$tag} OK Namespace completed\r\n";
        }
        if ($upper === 'LIST "" "*"' || $upper === 'LIST "" "*" RETURN (SPECIAL-USE)') {
            $out = '';
            foreach ($this->list as $entry) {
                $out .= '* LIST '.$entry."\r\n";
            }

            return $out.$tag." OK List completed\r\n";
        }
        if ($upper === 'LIST "" ""') {
            preg_match('/^\(\("[^"]*" "(.)"\)/', $this->namespace, $match);

            return '* LIST (\\Noselect) "'.($match[1] ?? '/')."\" \"\"\r\n{$tag} OK List completed\r\n";
        }
        if (preg_match('/^(SELECT|EXAMINE) "((?:[^"\\\\]|\\\\.)*)"( \(CONDSTORE\))?$/i', $command, $match) === 1) {
            return $this->openFolder($tag, strtoupper($match[1]), stripcslashes($match[2]), isset($match[3]) && $match[3] !== '');
        }
        if (preg_match('/^UID SEARCH UID (\d+):\*$/i', $command, $match) === 1) {
            return $this->search($tag, (int) $match[1]);
        }
        if (strtoupper($command) === 'UID SEARCH ALL') {
            $uids = array_keys($this->messagesIn($this->selected ?? $this->folder));
            sort($uids);

            return '* SEARCH'.($uids === [] ? '' : ' '.implode(' ', $uids))."\r\n".$tag." OK Search completed\r\n";
        }
        if (preg_match('/^UID FETCH (\S+) \(((?:[^()]|\([^()]*\))*)\)(?: \(CHANGEDSINCE (\d+)( VANISHED)?\))?$/i', $command, $match) === 1) {
            return $this->fetch($tag, $match[1], $match[2], isset($match[3]) ? (int) $match[3] : null, isset($match[4]) && $match[4] !== '');
        }
        if ($upper === 'LOGOUT') {
            return "* BYE Logging out\r\n".$tag." OK Logout completed\r\n";
        }

        return $this->handleWrite($tag, $command) ?? $tag." BAD Unknown command\r\n";
    }

    private function loginReply(string $tag, string $command): string
    {
        preg_match('/^LOGIN "((?:[^"\\\\]|\\\\.)*)" "((?:[^"\\\\]|\\\\.)*)"$/s', $command, $match);
        $login = stripcslashes($match[1] ?? '');
        $password = stripcslashes($match[2] ?? '');
        if ($login !== $this->login || $password !== $this->password) {
            return $tag." NO [AUTHENTICATIONFAILED] Invalid credentials\r\n";
        }

        return $this->capabilitiesOnLogin
            ? $tag." OK [CAPABILITY {$this->capabilities}] Logged in\r\n"
            : $tag." OK Logged in\r\n";
    }

    private function openFolder(string $tag, string $verb, string $name, bool $condStore): string
    {
        if (! $this->exists($name)) {
            return $tag." NO [NONEXISTENT] Mailbox does not exist\r\n";
        }
        $this->selected = $name;
        $messages = $this->messagesIn($name);
        $uids = array_keys($messages);
        $next = $uids === [] ? 1 : max($uids) + 1;
        $validity = $name === $this->folder ? $this->uidValidity : $this->folders[$name]['uidValidity'];
        $out = '* '.count($messages)." EXISTS\r\n* OK [UIDVALIDITY {$validity}] UIDs valid\r\n";
        if ($this->sendUidNext) {
            $out .= "* OK [UIDNEXT {$next}] Predicted next UID\r\n";
        }
        if ($condStore && ($this->has('CONDSTORE') || $this->has('QRESYNC'))) {
            $out .= $this->noModSeq ? "* OK [NOMODSEQ] No mod-sequences\r\n" : "* OK [HIGHESTMODSEQ {$this->highestModSeq}] Highest\r\n";
        }
        $mode = $verb === 'EXAMINE' ? 'READ-ONLY' : 'READ-WRITE';

        return $out.$tag." OK [{$mode}] {$verb} completed\r\n";
    }

    private function search(string $tag, int $from): string
    {
        $uids = array_keys($this->messagesIn($this->selected ?? $this->folder));
        $hits = array_filter($uids, static fn (int $uid): bool => $uid >= $from);
        if ($hits === [] && $uids !== []) {
            // RFC 3501: `n:*` always includes the highest UID.
            $hits = [max($uids)];
        }
        sort($hits);

        return '* SEARCH'.($hits === [] ? '' : ' '.implode(' ', $hits))."\r\n".$tag." OK Search completed\r\n";
    }

    private function fetch(string $tag, string $set, string $items, ?int $changedSince, bool $vanished): string
    {
        if ($this->noModSeq && ($changedSince !== null || str_contains($items, 'MODSEQ'))) {
            // RFC 7162 3.1.2.2: a NOMODSEQ folder rejects MODSEQ and CHANGEDSINCE.
            return $tag." BAD Mailbox does not support mod-sequences\r\n";
        }
        $messages = $this->messagesIn($this->selected ?? $this->folder);
        $out = '';
        if ($vanished && $this->vanished !== []) {
            $out .= '* VANISHED (EARLIER) '.implode(',', $this->vanished)."\r\n";
        }
        $sequence = 0;
        foreach ($this->expand($set, array_keys($messages)) as $uid) {
            $message = $messages[$uid] ?? null;
            $sequence++;
            if ($message === null || ($changedSince !== null && ($message['modseq'] ?? 1) <= $changedSince)) {
                continue;
            }
            $parts = $this->fetchParts($uid, $message, $items);
            if ($parts === null) {
                return "* BYE Connection dropped\r\n";
            }
            $out .= '* '.$sequence.' FETCH ('.implode(' ', $parts).")\r\n";
        }

        return $out.$tag." OK Fetch completed\r\n";
    }

    /**
     * @param  FakeMessage  $message
     * @return list<string>|null null for a dropped connection
     */
    private function fetchParts(int $uid, array $message, string $items): ?array
    {
        $parts = ['UID '.$uid];
        if (str_contains($items, 'FLAGS')) {
            $parts[] = 'FLAGS ('.implode(' ', $message['flags'] ?? []).')';
        }
        if (str_contains($items, 'INTERNALDATE')) {
            $parts[] = 'INTERNALDATE "'.($message['internalDate'] ?? '01-Jan-2026 10:00:00 +0000').'"';
        }
        if (str_contains($items, 'RFC822.SIZE')) {
            $parts[] = 'RFC822.SIZE '.($message['size'] ?? 1000);
        }
        if (str_contains($items, 'MODSEQ')) {
            $parts[] = 'MODSEQ ('.($message['modseq'] ?? 1).')';
        }
        if (str_contains($items, 'BODYSTRUCTURE')) {
            $parts[] = 'BODYSTRUCTURE '.($message['structure'] ?? '("TEXT" "PLAIN" NIL NIL NIL "7BIT" 0 0)');
        }
        if (preg_match('/BODY\.PEEK\[(HEADER\.FIELDS \([^)]*\))\]/', $items, $header) === 1) {
            $headers = $message['headers'] ?? '';
            $parts[] = 'BODY['.$header[1].'] {'.strlen($headers)."}\r\n".$headers;
        }
        if (str_contains($items, 'BODY.PEEK[]')) {
            $raw = $message['raw'] ?? '';
            $parts[] = 'BODY[] {'.strlen($raw)."}\r\n".$raw;
        }
        if (preg_match('/BODY\.PEEK\[([\d.]+)\]/', $items, $section) === 1) {
            if ($this->byeOnSections > 0) {
                $this->byeOnSections--;

                return null;
            }
            $body = $message['sections'][$section[1]] ?? '';
            $parts[] = 'BODY['.$section[1].'] {'.strlen($body)."}\r\n".$body;
        }

        return $parts;
    }

    private function handleWrite(string $tag, string $command): ?string
    {
        if (preg_match('/^UID STORE (\S+) ([+-]?)FLAGS\.SILENT \(([^)]*)\)$/i', $command, $match) === 1) {
            $this->storeFlags($this->selected ?? $this->folder, $match[1], $match[2], $match[3] === '' ? [] : explode(' ', $match[3]));

            return $tag." OK Store completed\r\n";
        }
        if (preg_match('/^UID (COPY|MOVE) (\S+) "((?:[^"\\\\]|\\\\.)*)"$/i', $command, $match) === 1) {
            return $this->copyOrMove($tag, strtoupper($match[1]), $match[2], stripcslashes($match[3]));
        }
        if (preg_match('/^UID EXPUNGE (\S+)$/i', $command, $match) === 1 || strtoupper($command) === 'EXPUNGE') {
            return $this->expungeDeleted($match[1] ?? null).$tag." OK Expunge completed\r\n";
        }
        if (preg_match('/^APPEND "((?:[^"\\\\]|\\\\.)*)" \(([^)]*)\)(?: "[^"]*")?$/i', $command, $match) === 1) {
            return $this->append($tag, stripcslashes($match[1]), $match[2]);
        }

        return $this->handleFolderWrite($tag, $command);
    }

    private function handleFolderWrite(string $tag, string $command): ?string
    {
        if (preg_match('/^CREATE "((?:[^"\\\\]|\\\\.)*)"$/i', $command, $match) === 1) {
            $name = stripcslashes($match[1]);
            if ($this->createPrefix !== null && ! str_starts_with($name, $this->createPrefix)) {
                return $tag." NO [CANNOT] Permission denied\r\n";
            }
            if ($this->exists($name)) {
                return $tag." NO [ALREADYEXISTS] Mailbox already exists\r\n";
            }
            $this->folders[$name] = ['uidValidity' => 1000 + count($this->folders), 'messages' => []];

            return $tag." OK Create completed\r\n";
        }
        if (preg_match('/^RENAME "((?:[^"\\\\]|\\\\.)*)" "((?:[^"\\\\]|\\\\.)*)"$/i', $command, $match) === 1) {
            $from = stripcslashes($match[1]);
            if (! isset($this->folders[$from])) {
                return $tag." NO [NONEXISTENT] Mailbox does not exist\r\n";
            }
            $this->folders[stripcslashes($match[2])] = $this->folders[$from];
            unset($this->folders[$from]);

            return $tag." OK Rename completed\r\n";
        }
        if (preg_match('/^DELETE "((?:[^"\\\\]|\\\\.)*)"$/i', $command, $match) === 1) {
            $name = stripcslashes($match[1]);
            if (! isset($this->folders[$name])) {
                return $tag." NO [NONEXISTENT] Mailbox does not exist\r\n";
            }
            unset($this->folders[$name]);

            return $tag." OK Delete completed\r\n";
        }

        return null;
    }

    /**
     * @param  list<string>  $flags
     */
    private function storeFlags(string $folder, string $set, string $operation, array $flags): void
    {
        $messages = $this->messagesIn($folder);
        foreach ($this->expand($set, array_keys($messages)) as $uid) {
            if (! isset($messages[$uid])) {
                continue;
            }
            $own = $messages[$uid]['flags'] ?? [];
            $own = match ($operation) {
                '+' => array_values(array_unique([...$own, ...$flags])),
                '-' => array_values(array_filter($own, static fn (string $flag): bool => ! in_array($flag, $flags, true))),
                default => $flags,
            };
            $messages[$uid]['flags'] = $own;
            $messages[$uid]['modseq'] = ++$this->highestModSeq;
        }
        $this->putMessages($folder, $messages);
    }

    private function copyOrMove(string $tag, string $verb, string $set, string $target): string
    {
        if ($verb === 'MOVE' && ! $this->has('MOVE')) {
            return $tag." BAD Unknown command\r\n";
        }
        if (! isset($this->folders[$target]) && $target !== $this->folder) {
            return $tag." NO [TRYCREATE] Mailbox does not exist\r\n";
        }
        $source = $this->selected ?? $this->folder;
        $messages = $this->messagesIn($source);
        $targetMessages = $this->messagesIn($target);
        $from = [];
        $to = [];
        $expunged = '';
        foreach ($this->expand($set, array_keys($messages)) as $uid) {
            if (! isset($messages[$uid])) {
                continue;
            }
            $newUid = $targetMessages === [] ? 1 : max(array_keys($targetMessages)) + 1;
            $targetMessages[$newUid] = $messages[$uid];
            $from[] = $uid;
            $to[] = $newUid;
            if ($verb === 'MOVE') {
                $expunged .= '* '.(array_search($uid, array_keys($messages), true) + 1)." EXPUNGE\r\n";
                unset($messages[$uid]);
            }
        }
        $this->putMessages($target, $targetMessages);
        $this->putMessages($source, $messages);
        $validity = $target === $this->folder ? $this->uidValidity : $this->folders[$target]['uidValidity'];
        $code = $this->has('UIDPLUS') && $from !== [] ? '[COPYUID '.$validity.' '.implode(',', $from).' '.implode(',', $to).'] ' : '';

        return $verb === 'MOVE'
            ? ($code !== '' ? '* OK '.$code."Moved\r\n" : '').$expunged.$tag." OK Move completed\r\n"
            : $tag.' OK '.$code."Copy completed\r\n";
    }

    private function expungeDeleted(?string $set): string
    {
        $folder = $this->selected ?? $this->folder;
        $messages = $this->messagesIn($folder);
        $only = $set === null ? null : $this->expand($set, array_keys($messages));
        $out = '';
        foreach (array_keys($messages) as $index => $uid) {
            if (in_array('\\Deleted', $messages[$uid]['flags'] ?? [], true) && ($only === null || in_array($uid, $only, true))) {
                $out .= '* '.($index + 1)." EXPUNGE\r\n";
                unset($messages[$uid]);
            }
        }
        $this->putMessages($folder, $messages);

        return $out;
    }

    private function append(string $tag, string $folder, string $flags): string
    {
        if (! $this->exists($folder)) {
            return $tag." NO [TRYCREATE] Mailbox does not exist\r\n";
        }
        $raw = (string) $this->literal;
        $this->literal = null;
        $this->appended[] = ['folder' => $folder, 'flags' => $flags, 'message' => $raw];
        $messages = $this->messagesIn($folder);
        $uid = $messages === [] ? 1 : max(array_keys($messages)) + 1;
        $messages[$uid] = ['raw' => $raw, 'size' => strlen($raw), 'flags' => $flags === '' ? [] : explode(' ', $flags), 'modseq' => ++$this->highestModSeq];
        $this->putMessages($folder, $messages);
        $validity = $folder === $this->folder ? $this->uidValidity : $this->folders[$folder]['uidValidity'];

        return $tag.' OK '.($this->has('UIDPLUS') ? "[APPENDUID {$validity} {$uid}] " : '')."Append completed\r\n";
    }

    private function exists(string $name): bool
    {
        return $name === $this->folder || isset($this->folders[$name]);
    }

    /**
     * @param  array<int, FakeMessage>  $messages
     */
    private function putMessages(string $folder, array $messages): void
    {
        ksort($messages);
        if ($folder === $this->folder) {
            $this->messages = $messages;
        } else {
            $this->folders[$folder]['messages'] = $messages;
        }
    }

    /**
     * UIDs named by a set (`*`, `n`, `a:b`, `a:*`, comma-separated).
     *
     * @param  list<int>  $uids  UIDs in the folder
     * @return list<int>
     */
    private function expand(string $set, array $uids): array
    {
        $highest = $uids === [] ? 0 : max($uids);
        $out = [];
        foreach (explode(',', $set) as $part) {
            [$from, $to] = str_contains($part, ':') ? explode(':', $part, 2) : [$part, $part];
            $from = $from === '*' ? $highest : (int) $from;
            $to = $to === '*' ? $highest : (int) $to;
            if ($from > $to) {
                [$from, $to] = [$to, $from];
            }
            if (! str_contains($part, ':') && ! str_contains($part, '*')) {
                $out[] = $from;

                continue;
            }
            foreach ($uids as $uid) {
                if ($uid >= $from && $uid <= $to) {
                    $out[] = $uid;
                }
            }
        }

        return $out;
    }
}
