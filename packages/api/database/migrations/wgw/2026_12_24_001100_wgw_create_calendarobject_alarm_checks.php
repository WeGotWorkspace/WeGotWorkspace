<?php

declare(strict_types=1);

use App\Database\Migrations\UpdaterProcessBindings;
use App\Database\Migrations\WgwMigration;
use App\Services\Notify\AlertDueScheduler;
use Illuminate\Database\Schema\Blueprint;

/**
 * When the reminder scan next needs to read each calendar object with an
 * alarm (#3068). The scan used to read the first 500 alarmed objects every
 * minute and never looked past them; now it reads only objects whose next
 * alarm falls in its window, and objects written since they were last read.
 * Existing objects are planned here, so the first scan has no backlog.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('calendarobject_alarm_checks')) {
            $this->wgw()->create('calendarobject_alarm_checks', function (Blueprint $table): void {
                $table->unsignedBigInteger('calendarobject_id')->primary();
                $table->string('etag', 64);
                // Unix time of the next alarm; null when none is left.
                $table->unsignedBigInteger('next_check_at')->nullable()->index();
            });
        }

        if ($this->wgwHasTable('calendarobjects') && $this->wgwHasTable('calendarobject_facts')) {
            UpdaterProcessBindings::ensure(app());
            app(AlertDueScheduler::class)->plan();
        }
    }

    public function down(): void
    {
        $this->wgw()->dropIfExists('calendarobject_alarm_checks');
    }
};
