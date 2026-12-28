<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Calendars\CalendarEventRepository;
use App\Services\Jmap\JmapAccountStateCodec;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\HandlesQueryArguments;

/**
 * CalendarEvent/query over the existing CalendarEventRepository::query().
 *
 * filter.inCalendars is injected (all owned VEVENT calendar uris) when the
 * client omits it BEFORE calling the repository — the shipped adapter's
 * loadRange() never sends it, and the 400 lives inside
 * resolveQueryCalendars(), not only in the REST FormRequest (spec §3).
 * queryState is recomposed account-wide with the envelope codec.
 *
 * Supported filter conditions: inCalendars, after + before (together), title.
 * Any other condition is refused with unsupportedFilter (RFC 8620 §5.5)
 * instead of being ignored, which would return every event (#3086).
 *
 * expandRecurrences (draft-ietf-jmap-calendars, #3087) returns a recurring
 * event once per occurrence in the after/before window, under the
 * occurrence id `{event id}/{rawurlencoded recurrence id}`, which
 * CalendarEvent/get reads.
 */
final class CalendarEventQueryMethod implements JmapMethodInterface
{
    use HandlesQueryArguments;

    private const SUPPORTED_FILTER_CONDITIONS = ['inCalendars', 'after', 'before', 'title'];

    public function __construct(private readonly CalendarEventRepository $events) {}

    public static function name(): string
    {
        return 'CalendarEvent/query';
    }

    public static function capability(): string
    {
        return JmapCapabilities::CALENDARS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $filter = $this->queryFilter($args, self::SUPPORTED_FILTER_CONDITIONS);

        $sort = $args['sort'] ?? [];
        if (! is_array($sort) || ! array_is_list($sort)) {
            throw new JmapMethodException('invalidArguments', 'sort must be null or an array of comparators.');
        }

        $position = $args['position'] ?? 0;
        if (! is_int($position) || $position < 0) {
            throw new JmapMethodException('invalidArguments', 'position must be a non-negative integer.');
        }

        $limit = $args['limit'] ?? null;
        if ($limit !== null && (! is_int($limit) || $limit < 1)) {
            throw new JmapMethodException('invalidArguments', 'limit must be null or a positive integer.');
        }

        $expand = $args['expandRecurrences'] ?? false;
        if (! is_bool($expand)) {
            throw new JmapMethodException('invalidArguments', 'expandRecurrences must be a boolean.');
        }
        if ($expand && (! isset($filter['after'], $filter['before']))) {
            throw new JmapMethodException('invalidArguments', 'expandRecurrences needs filter.after and filter.before.');
        }
        if ($expand && $this->windowExceeds($filter['after'], $filter['before'], JmapCapabilities::MAX_EXPANDED_QUERY_DURATION)) {
            throw new JmapMethodException('invalidArguments', 'An expanded window may be at most '.JmapCapabilities::MAX_EXPANDED_QUERY_DURATION.' long (maxExpandedQueryDuration).');
        }

        $tokens = $this->events->calendarSyncTokens($username);
        $queryState = JmapAccountStateCodec::compose($tokens);

        $inCalendars = $filter['inCalendars'] ?? null;
        if ($inCalendars === []) {
            // An explicit empty selection matches nothing.
            return $this->response($username, $queryState, [], $position, 0, $limit);
        }
        if (! is_array($inCalendars)) {
            if ($tokens === []) {
                return $this->response($username, $queryState, [], $position, 0, $limit);
            }
            $filter['inCalendars'] = array_keys($tokens);
        }

        $result = $this->events->query($username, $filter, $sort, $position, $limit, $expand);

        return $this->response(
            $username,
            $queryState,
            $result['ids'],
            $result['position'],
            $result['total'],
            $limit,
        );
    }

    /**
     * True when before lies past after plus the duration. An unreadable date
     * is left to the window parser, which refuses it.
     */
    private function windowExceeds(mixed $after, mixed $before, string $duration): bool
    {
        if (! is_string($after) || ! is_string($before)) {
            return false;
        }
        try {
            $utc = new \DateTimeZone('UTC');

            return new \DateTimeImmutable($before, $utc) > (new \DateTimeImmutable($after, $utc))->add(new \DateInterval($duration));
        } catch (\Exception) {
            return false;
        }
    }

    /**
     * @param  list<string>  $ids
     * @return array<string, mixed>
     */
    private function response(
        string $username,
        string $queryState,
        array $ids,
        int $position,
        int $total,
        ?int $limit,
    ): array {
        $response = [
            'accountId' => $username,
            'queryState' => $queryState,
            'canCalculateChanges' => false,
            'position' => $position,
            'ids' => $ids,
            'total' => $total,
        ];
        if ($limit !== null) {
            $response['limit'] = $limit;
        }

        return $response;
    }
}
