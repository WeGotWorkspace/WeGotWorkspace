<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\HandlesGetArguments;
use App\Services\Threads\Jmap\ThreadEntryAccountState;
use App\Services\Threads\Jmap\ThreadEntryReader;

/**
 * ThreadEntry/get (#3224): entries by id, each checked against its subject (a
 * Docs file's Drive share, a task's list). An id the caller cannot see, or an
 * entry its subject has left (rule 4 of docs/architecture/threads.md), is in
 * `notFound`. `ids: null` is refused: read one subject with ThreadEntry/query.
 */
final class ThreadEntryGetMethod implements JmapMethodInterface
{
    use HandlesGetArguments;

    public function __construct(
        private readonly ThreadEntryReader $reader,
        private readonly ThreadEntryAccountState $state,
    ) {}

    public static function name(): string
    {
        return 'ThreadEntry/get';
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
        $ids = $this->requestedIds($args);
        if ($ids === null) {
            throw new JmapMethodException('requestTooLarge', 'ThreadEntry/get needs ids; list a thread with ThreadEntry/query.');
        }
        $state = $this->state->state($username);
        $entries = $this->reader->entries($username, $ids);
        $projection = $this->getProjection($args);
        $list = [];
        $notFound = [];
        foreach ($ids as $id) {
            if (isset($entries[$id])) {
                $list[] = $projection->apply($entries[$id]);
            } else {
                $notFound[] = $id;
            }
        }

        return ['accountId' => $username, 'state' => $state, 'list' => $list, 'notFound' => $notFound];
    }
}
