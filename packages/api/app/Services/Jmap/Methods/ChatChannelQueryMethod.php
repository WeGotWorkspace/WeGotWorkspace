<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Models\ChatChannelMeta;
use App\Services\Chat\ChatChannelRepository;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\HandlesQueryArguments;

/**
 * ChatChannel/query (RFC 8620 §5.5): the ids of the channels ChatChannel/get
 * enumerates, one page at a time (`position`/`limit` in, `total` out), so a
 * client lists the channels without a get-all (#3218, paging rule #3134).
 *
 * Order is fixed: name (case-insensitive), then id. Filters:
 * - `kind`: `channel`, `meeting` or `dm`;
 * - `room`: the channel an RTC room belongs to, matched case-insensitively on
 *   the meeting `guestRoomCode`, the channel id, or the public id (the id
 *   without its `chat-grp-` or `chat-` prefix), as the invite link resolves it.
 *
 * queryState hashes the ordered result ids, so it moves only when the page
 * contents can shift (a channel added, removed or renamed), not on every
 * message posted. A client that sees it change between pages lists again.
 */
final class ChatChannelQueryMethod implements JmapMethodInterface
{
    use HandlesQueryArguments;

    private const KINDS = [ChatChannelMeta::KIND_CHANNEL, ChatChannelMeta::KIND_MEETING, ChatChannelMeta::KIND_DM];

    public function __construct(private readonly ChatChannelRepository $channels) {}

    public static function name(): string
    {
        return 'ChatChannel/query';
    }

    public static function capability(): string
    {
        return JmapCapabilities::CHAT;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $filter = $this->queryFilter($args, ['kind', 'room']);
        $this->rejectQuerySort($args, 'name, then id');
        [$position, $limit] = $this->queryWindowArguments($args);

        $kind = $filter['kind'] ?? null;
        if (array_key_exists('kind', $filter) && ! in_array($kind, self::KINDS, true)) {
            throw new JmapMethodException('invalidArguments', 'filter.kind must be one of: '.implode(', ', self::KINDS).'.');
        }
        $room = $filter['room'] ?? null;
        if (array_key_exists('room', $filter) && (! is_string($room) || trim($room) === '')) {
            throw new JmapMethodException('invalidArguments', 'filter.room must be a non-empty string.');
        }

        $rows = [];
        foreach ($this->channels->list($username)['list'] as $channel) {
            if ($kind !== null && ($channel['kind'] ?? null) !== $kind) {
                continue;
            }
            if (is_string($room) && ! self::belongsToRoom($channel, $room)) {
                continue;
            }
            $rows[] = ['id' => (string) $channel['id'], 'name' => mb_strtolower((string) ($channel['name'] ?? ''))];
        }
        // Byte order (strcmp): `<=>` would compare numeric names such as "9" and "10" as numbers.
        usort($rows, static fn (array $a, array $b): int => strcmp($a['name'], $b['name']) ?: strcmp($a['id'], $b['id']));
        $ids = array_column($rows, 'id');

        return $this->queryResponse($username, self::queryState($ids), $ids, $position, $limit);
    }

    /**
     * @param  array<string, mixed>  $channel
     */
    private static function belongsToRoom(array $channel, string $room): bool
    {
        $needle = mb_strtolower(trim($room));
        $guest = $channel['guestRoomCode'] ?? null;
        if (is_string($guest) && $guest !== '' && mb_strtolower(trim($guest)) === $needle) {
            return true;
        }
        $id = mb_strtolower((string) $channel['id']);
        foreach (['chat-grp-', 'chat-'] as $prefix) {
            if (str_starts_with($id, $prefix)) {
                return $id === $needle || substr($id, strlen($prefix)) === $needle;
            }
        }

        return $id === $needle;
    }

    /**
     * @param  list<string>  $ids
     */
    private static function queryState(array $ids): string
    {
        return 'q'.substr(hash('sha256', implode("\n", $ids)), 0, 24);
    }
}
