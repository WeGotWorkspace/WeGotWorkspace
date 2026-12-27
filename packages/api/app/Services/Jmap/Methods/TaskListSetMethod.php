<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\JmapSetErrors;
use App\Services\Jmap\Methods\Concerns\ValidatesSetArguments;
use App\Services\Tasks\TaskListRepository;
use Illuminate\Support\Facades\DB;

/**
 * TaskList/set (draft-ietf-jmap-tasks-07 §3.3) over TaskListRepository
 * create/update/delete, so every write keeps going through Sabre (synctokens,
 * share notifications, owner moves). The -07 TaskList is translated to the REST
 * payload by {@see TaskListPayload}.
 *
 * - `onDestroyRemoveTasks` replaces `onDestroyRemoveContents`; without it a list
 *   with tasks is refused with `taskListHasTask`.
 * - `onSuccessSetIsDefault` is accepted and ignored: the default list is the Inbox
 *   and cannot change, which -07 allows ("MUST be ignored" when not permitted).
 * - A sharee destroying a shared list dismisses their copy; the Inbox and Team
 *   lists cannot be destroyed (`forbidden`).
 */
final class TaskListSetMethod implements JmapMethodInterface
{
    use ValidatesSetArguments;

    public function __construct(private readonly TaskListRepository $taskLists) {}

    public static function name(): string
    {
        return 'TaskList/set';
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
        $oldState = $this->taskLists->jmapState($username);
        $this->guardIfInState($args, $oldState);
        [$create, $update, $destroy] = $this->setOperations($args);
        $isDefault = $args['onSuccessSetIsDefault'] ?? null;
        if ($isDefault !== null && ! is_string($isDefault)) {
            throw new JmapMethodException('invalidArguments', 'onSuccessSetIsDefault must be null or an id.');
        }
        $removeTasks = $args['onDestroyRemoveTasks'] ?? false;
        if (! is_bool($removeTasks)) {
            throw new JmapMethodException('invalidArguments', 'onDestroyRemoveTasks must be a boolean.');
        }

        $created = [];
        $notCreated = [];
        foreach ($create as $creationId => $payload) {
            try {
                $created[(string) $creationId] = $this->create($username, $payload);
            } catch (ApiHttpException $e) {
                $notCreated[(string) $creationId] = JmapSetErrors::fromApiException($e);
            } catch (\Throwable $e) {
                $notCreated[(string) $creationId] = JmapSetErrors::serverFail($e);
            }
        }

        $updated = [];
        $notUpdated = [];
        foreach ($update as $taskListId => $patch) {
            $taskListId = (string) $taskListId;
            try {
                // One transaction: a refused patch rolls the restore back, as on REST.
                DB::connection('wgw')->transaction(function () use ($username, $taskListId, $patch): void {
                    if (is_array($patch) && ($patch['isSubscribed'] ?? null) === true) {
                        $this->taskLists->restoreWhenSubscribing($username, $taskListId, ['isSubscribed' => true]);
                    }
                    $current = TaskListRightsMapper::toJmap($this->taskLists->show($username, $taskListId));
                    $this->taskLists->update($username, $taskListId, TaskListPayload::forUpdate($patch, $current));
                });
                $updated[$taskListId] = null;
            } catch (ApiHttpException $e) {
                $notUpdated[$taskListId] = JmapSetErrors::fromApiException($e);
            } catch (\Throwable $e) {
                $notUpdated[$taskListId] = JmapSetErrors::serverFail($e);
            }
        }

        $destroyed = [];
        $notDestroyed = [];
        foreach ($destroy as $taskListId) {
            if (! is_string($taskListId) || $taskListId === '') {
                continue;
            }
            try {
                $this->taskLists->delete($username, $taskListId, ['onDestroyRemoveContents' => $removeTasks]);
                $destroyed[] = $taskListId;
            } catch (ApiHttpException $e) {
                $notDestroyed[$taskListId] = JmapSetErrors::fromApiException($e);
            } catch (\Throwable $e) {
                $notDestroyed[$taskListId] = JmapSetErrors::serverFail($e);
            }
        }

        return [
            'accountId' => $username,
            'oldState' => $oldState,
            'newState' => $this->taskLists->jmapState($username),
            'created' => $created,
            'updated' => $updated,
            'destroyed' => $destroyed,
            'notCreated' => $notCreated,
            'notUpdated' => $notUpdated,
            'notDestroyed' => $notDestroyed,
        ];
    }

    /**
     * @return array<string, mixed> the created -07 TaskList
     */
    private function create(string $username, mixed $payload): array
    {
        [$rest, $shareWith] = TaskListPayload::forCreate($payload);

        // One transaction (Sabre uses the same PDO): a refused share leaves no list behind.
        $list = DB::connection('wgw')->transaction(function () use ($username, $rest, $shareWith): array {
            $list = $this->taskLists->create($username, $rest);
            if ($shareWith !== null) {
                $list = $this->taskLists->update($username, (string) $list['id'], ['shareWith' => $shareWith]);
            }

            return $list;
        });

        return TaskListRightsMapper::toJmap($list);
    }
}
