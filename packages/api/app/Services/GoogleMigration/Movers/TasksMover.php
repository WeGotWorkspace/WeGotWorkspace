<?php

declare(strict_types=1);

namespace App\Services\GoogleMigration\Movers;

use App\Services\Calendars\CalendarCollectionUris;
use App\Services\GoogleMigration\Google\GoogleItemConverter;
use App\Services\GoogleMigration\Google\GoogleWorkspaceReader;
use App\Services\GoogleMigration\Wgw\WgwCollectionWriter;

/** Google Tasks lists → task lists; the first (default) list lands in the person's inbox (#2930). */
final class TasksMover implements GoogleMover
{
    public function __construct(private readonly GoogleWorkspaceReader $google, private readonly WgwCollectionWriter $wgw) {}

    public function step(MoveStep $step): bool
    {
        $job = $step->job;
        if (! isset($step->cursor['lists'])) {
            $lists = [];
            foreach ($this->google->taskLists($job->google_email) as $i => $list) {
                $name = (string) ($list['title'] ?? 'Tasks');
                $target = $i === 0
                    ? CalendarCollectionUris::TASK_INBOX
                    : $this->wgw->ensureTaskList($job->username, Slug::collectionId('google', $name, (string) $list['id']), $name);
                $lists[] = ['gid' => (string) $list['id'], 'target' => $target, 'name' => $name];
                $step->count('lists');
            }
            $step->cursor = ['lists' => $lists, 'li' => 0];
        }
        while ($step->cursor['li'] < count($step->cursor['lists'])) {
            $list = $step->cursor['lists'][$step->cursor['li']];
            // Fetch a list once; later steps resume from the task index `ti`.
            if (! isset($step->cursor['ti'])) {
                $step->putJson('tasks', $this->google->tasks($job->google_email, $list['gid']));
                $step->cursor['ti'] = 0;
            }
            $tasks = $step->getJson('tasks');
            while ($step->cursor['ti'] < count($tasks)) {
                $task = $tasks[$step->cursor['ti']++];
                if (($task['deleted'] ?? false) !== true) {
                    try {
                        $step->count('tasks_'.$this->wgw->upsertTask($job->username, $list['target'], 'google-task-'.$task['id'], GoogleItemConverter::taskToIcs($task)));
                    } catch (\Throwable $e) {
                        $step->count('tasks_failed');
                        $step->loss('task "'.mb_substr((string) ($task['title'] ?? ''), 0, 80)."\" in \"{$list['name']}\"", $e->getMessage());
                    }
                }
                if (! $step->timeLeft()) {
                    return false;
                }
            }
            unset($step->cursor['ti']);
            $step->cursor['li']++;
            if (! $step->timeLeft()) {
                return false;
            }
        }
        @unlink($step->scratch('tasks'));

        return true;
    }
}
