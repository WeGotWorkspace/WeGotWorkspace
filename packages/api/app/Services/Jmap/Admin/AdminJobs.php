<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Search\SearchReindexStateService;
use App\Services\Update\UpdateStateService;
use App\Services\Update\UpdateStateStore;

/**
 * The `AdminJob` objects (#3231): one per kind of long admin job, with the kind as id.
 * `update` is the updater (check, apply, progress, log); `search_reindex` the search index
 * rebuild. Both run from their state files, so a job started in another tab or by the CLI
 * shows here too.
 *
 * The state is two halves, one digest per job, so `/changes` can name the job that moved.
 * The digest covers the cheap progress fields, the last check and result, and the log: the
 * same read the progress poll did (#2242), so a push check stays cheap while an update runs.
 */
final class AdminJobs
{
    public const UPDATE = 'update';

    public const SEARCH_REINDEX = 'search_reindex';

    public const IDS = [self::UPDATE, self::SEARCH_REINDEX];

    /** The properties `update` serves without the environment checks and the release read. */
    public const UPDATE_PROGRESS_PROPERTIES = [
        'id', 'kind', 'inProgress', 'phase', 'current', 'download', 'phaseProgress', 'cancelRequested', 'cancelAllowed',
    ];

    /** The properties `update` serves from the log file alone (the log pane's refresh). */
    public const UPDATE_LOG_PROPERTIES = ['id', 'kind', 'logLines'];

    public function __construct(
        private readonly UpdateStateService $updates,
        private readonly UpdateStateStore $updateStore,
        private readonly SearchReindexStateService $search,
    ) {}

    /**
     * @param  list<string>|null  $properties  the /get projection; progress-only needs no full read
     * @return array<string, mixed>
     */
    public function object(string $id, ?array $properties = null): array
    {
        if ($id === self::SEARCH_REINDEX) {
            $state = $this->search->snapshot();

            return ['id' => $id, 'kind' => $id] + $state + ['cancelAllowed' => (bool) ($state['inProgress'] ?? false)];
        }
        if ($properties !== null && array_diff($properties, self::UPDATE_LOG_PROPERTIES) === []) {
            return ['id' => $id, 'kind' => $id, 'logLines' => $this->updateStore->readLog()];
        }
        if ($properties !== null && array_diff($properties, self::UPDATE_PROGRESS_PROPERTIES) === []) {
            return ['id' => $id, 'kind' => $id] + $this->updates->progress();
        }
        $state = $this->updates->snapshot();
        // The backup files are `AdminBackup` objects.
        unset($state['backups']);

        return ['id' => $id, 'kind' => $id] + $state + ['logLines' => $this->updateStore->readLog()];
    }

    public function state(): string
    {
        return $this->updateState().$this->searchState();
    }

    /**
     * The ids whose half of the state differs from $since.
     *
     * @return list<string>
     */
    public function changedSince(string $since): array
    {
        if (strlen($since) !== 16) {
            return self::IDS;
        }
        $changed = [];
        if (substr($since, 0, 8) !== $this->updateState()) {
            $changed[] = self::UPDATE;
        }
        if (substr($since, 8) !== $this->searchState()) {
            $changed[] = self::SEARCH_REINDEX;
        }

        return $changed;
    }

    private function updateState(): string
    {
        $stored = $this->updateStore->read();

        return substr(AdminStates::digest([
            $this->updates->progress(),
            $stored['latest'] ?? null,
            $stored['last_checked_at'] ?? null,
            $stored['last_check_error'] ?? null,
            $stored['last_result'] ?? null,
            $this->updateStore->readLog(),
        ]), 0, 8);
    }

    private function searchState(): string
    {
        return substr(AdminStates::digest($this->search->snapshot()), 0, 8);
    }
}
