<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * Per-task JMAP rows (#3170 chunk C, spec decision 6): every task id a
 * client was handed, with its list and object uri, so Task/changes can name
 * destroyed ids. Built like jmap_calendar_event_states, without its
 * state_token: per-task concurrency uses the task etag (`wgw:etag`, spec
 * decision 3). Its own table, not a kind column on the Calendar one: a task
 * id and an event id can be the same string, and Calendar keeps its table.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if ($this->wgwHasTable('jmap_task_states')) {
            return;
        }

        $this->wgw()->create('jmap_task_states', function (Blueprint $table): void {
            $table->id();
            $table->string('username', 255);
            $table->string('task_id', 255);
            $table->string('task_list_id', 255);
            $table->string('object_uri', 255);
            $table->string('etag', 255)->nullable();
            $table->timestamps();

            $table->unique(['username', 'task_id']);
            $table->index(['username', 'task_list_id']);
            $table->index(['username', 'object_uri']);
        });
    }

    public function down(): void
    {
        $this->wgw()->dropIfExists('jmap_task_states');
    }
};
