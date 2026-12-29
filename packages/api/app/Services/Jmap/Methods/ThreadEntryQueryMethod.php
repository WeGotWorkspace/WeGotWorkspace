<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\ReadsThreadSubjectFilter;
use App\Services\Threads\Jmap\ThreadEntryReader;

/**
 * ThreadEntry/query (#3224): the entries of one subject's thread in thread
 * order (a Docs file: each root, then its replies; a shared subject: arrival
 * order). Pages with `position` or `anchor`/`anchorOffset` and `limit`. The
 * `queryState` is the thread's own state, for ThreadEntry/queryChanges. WGW
 * extension: the response says `canPost`, whether the caller may comment.
 */
final class ThreadEntryQueryMethod implements JmapMethodInterface
{
    use ReadsThreadSubjectFilter;

    public function __construct(private readonly ThreadEntryReader $reader) {}

    public static function name(): string
    {
        return 'ThreadEntry/query';
    }

    public static function capability(): string
    {
        return JmapCapabilities::THREADS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $filter = $this->subjectFilter($args);
        [$position, $limit] = $this->queryWindowArguments($args);
        // A page never holds more ids than one ThreadEntry/get accepts (RFC 8620 §5.5 lets the server cap `limit`).
        $limit = min($limit ?? JmapCapabilities::MAX_OBJECTS_IN_GET, JmapCapabilities::MAX_OBJECTS_IN_GET);
        $thread = $this->readSubject($this->reader, fn (ThreadEntryReader $reader): array => $reader->thread($username, $filter['subjectType'], $filter['subjectId']));

        $ids = [];
        foreach ($thread['entries'] as $entry) {
            if ($filter['rootId'] === null || $entry['id'] === $filter['rootId'] || $entry['parentId'] === $filter['rootId']) {
                $ids[] = (string) $entry['id'];
            }
        }
        $anchor = $args['anchor'] ?? null;
        if ($anchor !== null) {
            $index = is_string($anchor) ? array_search($anchor, $ids, true) : false;
            if ($index === false) {
                throw new JmapMethodException('anchorNotFound', 'anchor is not in the results.');
            }
            $offset = $args['anchorOffset'] ?? 0;
            if (! is_int($offset)) {
                throw new JmapMethodException('invalidArguments', 'anchorOffset must be an integer.');
            }
            $position = max(0, $index + $offset);
        }

        $response = $this->queryResponse($username, $thread['state'], $ids, $position, $limit);
        $response['canCalculateChanges'] = $filter['rootId'] === null;
        $response['canPost'] = $thread['canPost'];

        return $response;
    }
}
