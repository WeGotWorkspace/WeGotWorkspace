<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\ReadsThreadSubjectFilter;
use App\Services\Threads\Jmap\ThreadEntryReader;

/**
 * ThreadEntry/queryChanges (#3224): what changed in one subject's thread since
 * a `queryState`. It answers conservatively (RFC 8620 §5.6): every changed
 * entry is in `removed`, and every changed entry still in the thread is in
 * `added` with its index, so a client fetches the changed entries with
 * ThreadEntry/get. A state from another thread, or one that expired, is
 * `cannotCalculateChanges`; more changes than `maxChanges` is `tooManyChanges`.
 * The change rows are read first; the whole thread is read only when something
 * changed, so a poll that finds nothing reads the change rows and a count.
 */
final class ThreadEntryQueryChangesMethod implements JmapMethodInterface
{
    use ReadsThreadSubjectFilter;

    public function __construct(private readonly ThreadEntryReader $reader) {}

    public static function name(): string
    {
        return 'ThreadEntry/queryChanges';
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
        if ($filter['rootId'] !== null) {
            throw new JmapMethodException('cannotCalculateChanges', 'A query with rootId has no changes; query it again.');
        }
        $since = $args['sinceQueryState'] ?? null;
        if (! is_string($since)) {
            throw new JmapMethodException('invalidArguments', 'sinceQueryState is required.');
        }
        $maxChanges = $args['maxChanges'] ?? null;
        if ($maxChanges !== null && (! is_int($maxChanges) || $maxChanges < 1)) {
            throw new JmapMethodException('invalidArguments', 'maxChanges must be null or a positive integer.');
        }

        $changes = $this->readSubject($this->reader, fn (ThreadEntryReader $reader): array => $reader->threadChanges($username, $filter['subjectType'], $filter['subjectId'], $since));
        if ($changes['changed'] === [] && $changes['destroyed'] === []) {
            // The common answer (every push ring, every Docs backup poll): nothing to place, so
            // only the size of the thread, never the thread itself.
            return [
                'accountId' => $username,
                'oldQueryState' => $since,
                'newQueryState' => $changes['newState'],
                'total' => $this->readSubject($this->reader, fn (ThreadEntryReader $reader): int => $reader->threadSize($username, $filter['subjectType'], $filter['subjectId'])),
                'removed' => [],
                'added' => [],
            ];
        }

        $thread = $this->readSubject($this->reader, fn (ThreadEntryReader $reader): array => $reader->thread($username, $filter['subjectType'], $filter['subjectId']));
        $index = array_flip(array_map(static fn (array $entry): string => (string) $entry['id'], $thread['entries']));
        $added = [];
        foreach ($changes['changed'] as $id) {
            if (isset($index[$id])) {
                $added[] = ['id' => $id, 'index' => $index[$id]];
            }
        }
        usort($added, static fn (array $a, array $b): int => $a['index'] <=> $b['index']);
        $removed = array_values(array_unique([...$changes['changed'], ...$changes['destroyed']]));
        if ($maxChanges !== null && count($removed) > $maxChanges) {
            throw new JmapMethodException('tooManyChanges', 'More changes than maxChanges; query the thread again.');
        }

        return [
            'accountId' => $username,
            'oldQueryState' => $since,
            'newQueryState' => $changes['newState'],
            'total' => count($index),
            'removed' => $removed,
            'added' => $added,
        ];
    }
}
