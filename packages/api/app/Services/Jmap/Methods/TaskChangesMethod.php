<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapAccountStateCodec;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\ValidatesChangesArguments;
use App\Services\Tasks\JmapTaskReader;
use App\Services\Tasks\JmapTaskStateService;

/**
 * Task/changes (draft-ietf-jmap-tasks-07 §4.4, #3170): per task, not per
 * list. The account state holds one Sabre synctoken per task list. A list
 * that is new since then reports every task created; a changed list reports
 * its Sabre delta; a list that is gone reports every task id ever handed out
 * for it destroyed. hasMoreChanges is always false, as on CalendarEvent/changes.
 */
final class TaskChangesMethod implements JmapMethodInterface
{
    use ValidatesChangesArguments;

    public function __construct(
        private readonly JmapTaskReader $reader,
        private readonly JmapTaskStateService $states,
    ) {}

    public function handle(string $username, array $args): array
    {
        $sinceState = $this->sinceState($args);
        $since = JmapAccountStateCodec::decompose($sinceState);
        if ($since === null) {
            throw new JmapMethodException('cannotCalculateChanges', 'Sync state is invalid or expired.');
        }

        $lists = $this->reader->lists($username);
        $tokens = $this->reader->tokens($lists);
        $created = [];
        $updated = [];
        $destroyed = [];
        foreach ($tokens as $taskListId => $token) {
            $taskListId = (string) $taskListId;
            $from = $since[$taskListId] ?? null;
            if ($from === $token) {
                continue;
            }
            $delta = $this->reader->changesInList($username, $taskListId, $lists[$taskListId], $from);
            array_push($created, ...$delta['created']);
            if ($from !== null) {
                array_push($updated, ...$delta['updated']);
                array_push($destroyed, ...$delta['destroyed']);
            }
        }
        foreach (array_keys(array_diff_key($since, $tokens)) as $goneListId) {
            array_push($destroyed, ...$this->states->idsForList($username, (string) $goneListId));
        }

        // RFC 8620 §5.2: an id is in one list only. A task that moved lists is
        // created in its new list, and an id that exists now is never destroyed.
        $created = array_values(array_unique($created));
        $updated = array_values(array_diff(array_unique($updated), $created));
        $destroyed = array_values(array_diff(array_unique($destroyed), $created, $updated));

        return [
            'accountId' => $username,
            'oldState' => $sinceState,
            'newState' => JmapAccountStateCodec::compose($tokens),
            'hasMoreChanges' => false,
            'created' => $created,
            'updated' => $updated,
            'destroyed' => $destroyed,
        ];
    }

    public static function name(): string
    {
        return 'Task/changes';
    }

    public static function capability(): string
    {
        return JmapCapabilities::TASKS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }
}
