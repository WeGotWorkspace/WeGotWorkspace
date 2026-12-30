<?php

declare(strict_types=1);

use App\Database\Migrations\UpdaterProcessBindings;
use App\Database\Migrations\WgwMigration;
use App\Services\Tasks\TaskQueryIndex;
use Illuminate\Database\Schema\Blueprint;

/**
 * What Task/query filters and sorts on, per task (#3304), so a query page
 * does not parse every VTODO of every list.
 *
 * `task_query_rows` holds one row per task of a VTODO object: its JMAP id,
 * the position of its component in the file, and the values the stored
 * filters and sorts read. It holds no task text: a title or text search
 * still reads the tasks. `task_query_state` records the etag the rows were
 * read from, so a query finds the objects written since, whichever code path
 * wrote them, and reads them again. Existing tasks are read here, so the
 * first load after an upgrade does not wait for them.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('task_query_state')) {
            $this->wgw()->create('task_query_state', function (Blueprint $table): void {
                $table->unsignedBigInteger('calendarobject_id')->primary();
                $table->string('etag', 64);
            });
        }
        if (! $this->wgwHasTable('task_query_rows')) {
            $this->wgw()->create('task_query_rows', function (Blueprint $table): void {
                $table->id();
                $table->unsignedBigInteger('calendarobject_id');
                $table->unsignedInteger('position');
                // Text: the values come from the stored VTODO and are compared whole.
                $table->text('task_id');
                $table->text('uid')->nullable();
                $table->text('progress')->nullable();
                $table->bigInteger('percent_complete')->nullable();
                $table->text('due')->nullable();
                $table->text('start')->nullable();
                $table->text('time_zone')->nullable();
                $table->bigInteger('sort_order')->nullable();
                $table->bigInteger('priority')->nullable();
                $table->text('created')->nullable();
                $table->text('updated')->nullable();
                // One row per component: overlapping refreshes cannot double it.
                $table->unique(['calendarobject_id', 'position']);
            });
        }

        // An older release's updater may run this in its own process.
        UpdaterProcessBindings::ensure(app());

        // Filled through the index itself, so the backfill and later queries
        // agree on what a row is.
        if ($this->wgwHasTable('calendarobjects')) {
            app(TaskQueryIndex::class)->refresh();
        }
    }

    public function down(): void
    {
        $this->wgw()->dropIfExists('task_query_rows');
        $this->wgw()->dropIfExists('task_query_state');
    }
};
