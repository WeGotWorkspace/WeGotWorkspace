<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods\Concerns;

use App\Exceptions\ApiHttpException;
use App\Services\Jmap\JmapMethodException;
use App\Services\Threads\Jmap\ThreadEntryReader;

/**
 * The FilterCondition of ThreadEntry/query and /queryChanges (#3224): one
 * subject (`subjectType` and `subjectId`, both required) and, for query,
 * optionally one Docs thread (`rootId`: the root and its replies).
 */
trait ReadsThreadSubjectFilter
{
    use HandlesQueryArguments;

    /**
     * @param  array<string, mixed>  $args
     * @return array{subjectType: string, subjectId: string, rootId: string|null}
     */
    private function subjectFilter(array $args): array
    {
        $filter = $this->queryFilter($args, ['subjectType', 'subjectId', 'rootId']);
        $this->rejectQuerySort($args);
        $type = $filter['subjectType'] ?? null;
        $id = $filter['subjectId'] ?? null;
        $root = $filter['rootId'] ?? null;
        if (! is_string($type) || $type === '' || ! is_string($id) || $id === '' || ($root !== null && ! is_string($root))) {
            throw new JmapMethodException('invalidArguments', 'filter needs subjectType and subjectId; rootId is an optional entry id.');
        }

        return ['subjectType' => $type, 'subjectId' => $id, 'rootId' => $root];
    }

    /**
     * Reads one subject's thread; a subject the caller cannot see is `forbidden`, the same
     * answer for one that does not exist.
     *
     * @template T
     *
     * @param  \Closure(ThreadEntryReader): T  $read
     * @return T
     */
    private function readSubject(ThreadEntryReader $reader, \Closure $read): mixed
    {
        try {
            return $read($reader);
        } catch (ApiHttpException $exception) {
            throw match ($exception->errorCode()) {
                'cannotCalculateChanges' => new JmapMethodException('cannotCalculateChanges', $exception->getMessage()),
                'tooManyChanges' => new JmapMethodException('tooManyChanges', $exception->getMessage()),
                'bad_request', 'invalidProperties', 'invalidArguments' => new JmapMethodException('invalidArguments', $exception->getMessage()),
                default => new JmapMethodException('forbidden', 'This thread is not there or not readable.'),
            };
        }
    }
}
