<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Calendars\CalendarCollectionAccess;
use App\Services\Calendars\CollectionKind;
use App\Services\Jmap\JmapAccountStateCodec;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\ValidatesChangesArguments;
use App\Services\Tasks\TaskListRepository;

/**
 * TaskList/changes (draft-ietf-jmap-tasks-07 §3.2), built like Calendar/changes: it
 * diffs list existence and Sabre synctokens. A task change bumps its list's
 * synctoken, so task activity also reports the list as `updated` (harmless: the
 * client refetches metadata that did not change). `hasMoreChanges` is false.
 */
final class TaskListChangesMethod implements JmapMethodInterface
{
    use ValidatesChangesArguments;

    public function __construct(
        private readonly TaskListRepository $taskLists,
        private readonly CalendarCollectionAccess $collectionAccess,
    ) {}

    public static function name(): string
    {
        return 'TaskList/changes';
    }

    public static function capability(): string
    {
        return JmapCapabilities::TASKS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $sinceState = $this->sinceState($args);
        $since = JmapAccountStateCodec::decompose($sinceState);
        if ($since === null) {
            throw new JmapMethodException('cannotCalculateChanges', 'Sync state is invalid or expired.');
        }

        // Provision the Inbox first, as TaskList/get and REST changes do.
        $this->taskLists->jmapState($username);
        $current = $this->taskLists->syncTokensFor(
            $this->collectionAccess->accessibleInstances($username, CollectionKind::TaskList),
        );

        $created = [];
        $updated = [];
        foreach ($current as $id => $token) {
            $id = (string) $id;
            if (! array_key_exists($id, $since)) {
                $created[] = $id;
            } elseif ($since[$id] !== $token) {
                $updated[] = $id;
            }
        }

        $destroyed = [];
        foreach (array_keys($since) as $id) {
            if (! array_key_exists($id, $current)) {
                $destroyed[] = (string) $id;
            }
        }

        return [
            'accountId' => $username,
            'oldState' => $sinceState,
            'newState' => JmapAccountStateCodec::compose($current),
            'hasMoreChanges' => false,
            'created' => $created,
            'updated' => $updated,
            'destroyed' => $destroyed,
        ];
    }
}
