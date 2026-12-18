<?php

declare(strict_types=1);

namespace App\Services\Jmap\FileNodes;

use App\Models\User;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\JmapRequestContext;
use App\Services\Jmap\Push\JmapPushEventId;

/**
 * The FileNode state every method returns: `<token>.<scopeHash>` (#1926, #2063, #2584).
 *
 * `token` is the global change sequence, encrypted for this user (see {@see self::encodeSeq()}),
 * so the state no longer shows how much is written on the whole server. A plain all-digit
 * `<seq>.<scopeHash>` from an older server is still accepted as a cursor, up to the sequence at the
 * upgrade (`jmap_file_node_meta.plain_cursor_max`), so no client resyncs and no plain number above
 * it can probe the live counter.
 * `scopeHash` is a 128-bit hash of what the user can see
 * apart from file changes: the sorted account roots (own tree plus member Teams) and the sorted
 * `(grant id, access)` pairs of the user's live, visible member grants. Joining or leaving a
 * Team, or a grant that is hidden (Epic #1915), added, revoked or changed in place, gives a new
 * state even when no file changed. A delta is only computed from a state with the current
 * `scopeHash`; any other state, including a legacy all-digit one or one with the grant-only
 * hash of #1926, answers `cannotCalculateChanges` and the client resyncs once.
 */
final class FileNodeSyncState
{
    private const TAG = 'WGWFNSEQ';

    public function __construct(
        private readonly FileNodeIndexService $index,
        private readonly FileNodeAccountSupport $accounts,
        private readonly JmapRequestContext $context,
        private readonly FileNodeSequence $sequence,
    ) {}

    public function current(string $username): string
    {
        return $this->encodeSeq($username, $this->seq()).'.'.$this->scopeHash($username);
    }

    /**
     * {@see current()} from the account roots and grant pairs the caller already read
     * ({@see FileNodeAccountSupport::accountRootsAndGrantPairs()}, or
     * {@see FileNodeAccountSupport::rootsAndGrantPairs()} on the push path).
     *
     * @param  list<string>  $accountRoots
     */
    public function forScope(string $username, array $accountRoots, string $grantPairs): string
    {
        return $this->encodeSeq($username, $this->seq()).'.'.self::hashScope($accountRoots, $grantPairs);
    }

    /**
     * The sequence as a deterministic per-user token: AES-256 over one 16-byte block, the
     * sequence (8 bytes) plus a fixed 64-bit tag, hex encoded. Equal sequence gives an equal
     * token for one user (the push rings are unchanged); another user's key gives another token.
     * The key comes from the application key and the immutable user id (HKDF), so a rename does
     * not move it; rotating the application key makes every token fail, which is one resync.
     */
    private function encodeSeq(string $username, int $seq): string
    {
        $block = openssl_encrypt(pack('P', $seq).self::TAG, 'aes-256-ecb', $this->key($username), OPENSSL_RAW_DATA | OPENSSL_ZERO_PADDING);

        return bin2hex((string) $block);
    }

    /** The sequence in a token, or null when it was not made with this user's key (forged, edited, other user, rotated key). */
    private function decodeSeq(string $username, string $token): ?int
    {
        if (preg_match('/^\d{1,19}$/', $token) === 1) {
            // A plain cursor from before #2584, up to the sequence at the upgrade. Above it, the
            // answer would show whether the number passed the live counter.
            $plain = (int) $token;

            return $plain <= $this->sequence->plainCursorMax() ? $plain : null;
        }
        if (preg_match('/^[0-9a-f]{32}$/', $token) !== 1) {
            return null;
        }
        $block = openssl_decrypt((string) hex2bin($token), 'aes-256-ecb', $this->key($username), OPENSSL_RAW_DATA | OPENSSL_ZERO_PADDING);
        if (! is_string($block) || strlen($block) !== 16 || ! hash_equals(self::TAG, substr($block, 8))) {
            return null;
        }
        $unpacked = unpack('P', substr($block, 0, 8));
        $seq = is_array($unpacked) ? $unpacked[1] : -1;

        return $seq >= 0 ? $seq : null;
    }

    private function key(string $username): string
    {
        $appKey = (string) config('app.key');
        if ($appKey === '') {
            throw new JmapMethodException('serverFail', 'The application key is not set.');
        }

        // Remembered for one JMAP batch only, so a rotated application key is never served stale.
        return $this->context->remember('filenode.state-key.'.$username, function () use ($appKey, $username): string {
            $id = User::query()->where('username', $username)->value('id');
            // No user row (a guest identity): the name is the only identity it has.
            $identity = $id !== null ? 'id:'.$id : 'name:'.$username;

            return hash_hkdf('sha256', $appKey, 32, 'wgw.filenode.state.v1|'.$identity);
        });
    }

    /** The change sequence, read once per JMAP batch; a write forgets it (FileNodeSequence::next, the dispatcher). */
    private function seq(): int
    {
        return $this->context->remember(FileNodeSequence::REMEMBER_KEY, fn (): int => $this->index->currentSeq());
    }

    public function scopeHash(string $username): string
    {
        ['accountRoots' => $accountRoots, 'grantPairs' => $grantPairs] = $this->accounts->accountRootsAndGrantPairs($username);

        return self::hashScope($accountRoots, $grantPairs);
    }

    /**
     * The state a page of changes ends in: `<token>.<scopeHash>.<nodeId>`, the last node of
     * that sequence the page held.
     */
    public function atPage(string $username, FileNodeChangeCursor $end): string
    {
        return $this->encodeSeq($username, $end->seq).'.'.$this->scopeHash($username).'.'.$end->nodeId;
    }

    /**
     * Where a delta starts.
     *
     * @throws JmapMethodException cannotCalculateChanges when the state is malformed, legacy or
     *                             from another set of roots or grants
     */
    public function since(string $username, string $state): FileNodeChangeCursor
    {
        if (preg_match('/^([0-9a-f]{32}|\d{1,19})\.([0-9a-f]{32})(?:\.([A-Za-z0-9_-]{1,64}))?$/D', $state, $matches) !== 1
            || ! hash_equals($this->scopeHash($username), $matches[2])) {
            throw new JmapMethodException('cannotCalculateChanges', 'Sync state is invalid or expired.');
        }
        $seq = $this->decodeSeq($username, $matches[1]);
        if ($seq === null) {
            throw new JmapMethodException('cannotCalculateChanges', 'Sync state is invalid or expired.');
        }

        return new FileNodeChangeCursor($seq, $matches[3] ?? null);
    }

    /**
     * The sequence of a state this server issued, whatever scope (roots and grants) it was taken under. A
     * FileNode/query `asOfState` is honoured by sequence alone (#2063): the client's catch-up from
     * that state is what notices a scope change, through `cannotCalculateChanges`.
     *
     * @throws JmapMethodException invalidArguments when the string is not a FileNode state
     */
    public function seqOf(string $username, string $state): int
    {
        $seq = preg_match('/^([0-9a-f]{32}|\d{1,19})\.[0-9a-f]{32}(?:\.|$)/', $state, $matches) === 1
            ? $this->decodeSeq($username, $matches[1])
            : null;
        if ($seq === null) {
            throw new JmapMethodException('invalidArguments', 'asOfState must be a FileNode state.');
        }

        return $seq;
    }

    /**
     * Length-prefixed root lines, then the grant pairs. The `roots` header keeps the basis
     * apart from the grant-only basis of #1926, so an old state never matches a new one.
     *
     * @param  list<string>  $accountRoots
     */
    private static function hashScope(array $accountRoots, string $grantPairs): string
    {
        $roots = array_values(array_unique($accountRoots));
        sort($roots, SORT_STRING);
        $basis = "roots\n";
        foreach ($roots as $root) {
            $basis .= strlen($root).':'.$root."\n";
        }

        return JmapPushEventId::hash('FileNode', $basis."grants\n".$grantPairs);
    }
}
