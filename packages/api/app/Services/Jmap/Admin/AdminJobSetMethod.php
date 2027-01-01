<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Exceptions\ApiHttpException;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ValidatesSetArguments;
use App\Services\Jmap\Methods\JmapMethodInterface;
use App\Services\Search\SearchReindexOperationsService;
use App\Services\Update\UpdateOperationsService;
use App\Services\Update\UpdateStateStore;

/**
 * AdminJob/set (urn:wgw:jmap:admin, #3231). Replaces `POST/DELETE /admin/update-jobs`,
 * `DELETE /admin/updates/log` and `POST/DELETE /admin/search/jobs`.
 *
 * - create `{ kind: "update", action: "check" }`, `{ kind: "update", action: "apply",
 *   version }` or `{ kind: "search_reindex" }` starts a run of that kind. The job ids are the
 *   kinds, so the created id is the kind. A check or a reindex runs inside the request, as
 *   the REST job did; progress shows on the job's state, which rings the `AdminJob` push type.
 * - update `{ cancelRequested: true }` asks the running job to stop; `{ logLines: [] }` on
 *   `update` clears the update log.
 * - destroy is refused: the jobs always exist.
 *
 * A refused start keeps the REST status and message in the SetError (`status`, `description`).
 */
final class AdminJobSetMethod implements JmapMethodInterface
{
    use ValidatesSetArguments;

    public function __construct(
        private readonly AdminAccess $access,
        private readonly AdminJobs $jobs,
        private readonly UpdateOperationsService $updates,
        private readonly UpdateStateStore $updateStore,
        private readonly SearchReindexOperationsService $search,
    ) {}

    public static function name(): string
    {
        return 'AdminJob/set';
    }

    public static function capability(): string
    {
        return JmapCapabilities::ADMIN;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $this->access->assert($username);
        $oldState = $this->jobs->state();
        $this->guardIfInState($args, $oldState);
        [$create, $update, $destroy] = $this->setOperations($args);

        $created = [];
        $notCreated = [];
        foreach ($create as $creationId => $object) {
            $error = $this->start(is_array($object) ? $object : []);
            if ($error === null) {
                $created[(string) $creationId] = ['id' => (string) ($object['kind'] ?? '')];
            } else {
                $notCreated[(string) $creationId] = $error;
            }
        }

        $updated = [];
        $notUpdated = [];
        foreach ($update as $id => $patch) {
            $id = (string) $id;
            $error = in_array($id, AdminJobs::IDS, true)
                ? $this->patch($id, is_array($patch) ? $patch : [])
                : AdminSetErrors::notFound();
            if ($error === null) {
                $updated[$id] = null;
            } else {
                $notUpdated[$id] = $error;
            }
        }

        $notDestroyed = [];
        foreach ($destroy as $id) {
            $notDestroyed[is_scalar($id) ? (string) $id : ''] = [
                'type' => 'forbidden',
                'description' => 'An AdminJob always exists; set cancelRequested to stop a run.',
            ];
        }

        return [
            'accountId' => $username,
            'oldState' => $oldState,
            'newState' => $this->jobs->state(),
            'created' => (object) $created,
            'updated' => (object) $updated,
            'destroyed' => [],
            'notCreated' => (object) $notCreated,
            'notUpdated' => (object) $notUpdated,
            'notDestroyed' => (object) $notDestroyed,
        ];
    }

    /**
     * @param  array<string, mixed>  $object
     * @return array<string, mixed>|null the SetError, or null when the run was started
     */
    private function start(array $object): ?array
    {
        $kind = $object['kind'] ?? null;
        try {
            if ($kind === AdminJobs::UPDATE) {
                match ($object['action'] ?? null) {
                    'check' => $this->updates->check(),
                    'apply' => $this->updates->apply($object),
                    default => throw new \InvalidArgumentException('action must be check or apply.'),
                };

                return null;
            }
            if ($kind === AdminJobs::SEARCH_REINDEX) {
                $this->search->run();

                return null;
            }

            return AdminSetErrors::invalid('kind must be update or search_reindex.');
        } catch (ApiHttpException $e) {
            return AdminSetErrors::fromApi($e);
        } catch (\InvalidArgumentException $e) {
            return AdminSetErrors::invalid($e->getMessage());
        } catch (\RuntimeException $e) {
            return AdminSetErrors::unavailable($e->getMessage());
        }
    }

    /**
     * @param  array<string, mixed>  $patch
     * @return array<string, mixed>|null
     */
    private function patch(string $id, array $patch): ?array
    {
        $allowed = $id === AdminJobs::UPDATE ? ['cancelRequested', 'logLines'] : ['cancelRequested'];
        $unknown = array_values(array_diff(array_map(strval(...), array_keys($patch)), $allowed));
        if ($unknown !== []) {
            return AdminSetErrors::unknownProperties($unknown);
        }
        if (array_key_exists('logLines', $patch) && $patch['logLines'] !== []) {
            return AdminSetErrors::invalid('logLines can only be set to [] (clear the log).');
        }
        if (array_key_exists('cancelRequested', $patch) && $patch['cancelRequested'] !== true) {
            return AdminSetErrors::invalid('cancelRequested can only be set to true.');
        }
        try {
            if (($patch['cancelRequested'] ?? false) === true) {
                $id === AdminJobs::UPDATE ? $this->updates->cancel() : $this->search->cancel();
            }
            if (array_key_exists('logLines', $patch)) {
                $this->updateStore->clearLog();
            }
        } catch (ApiHttpException $e) {
            return AdminSetErrors::fromApi($e);
        } catch (\InvalidArgumentException $e) {
            return AdminSetErrors::invalid($e->getMessage());
        }

        return null;
    }
}
