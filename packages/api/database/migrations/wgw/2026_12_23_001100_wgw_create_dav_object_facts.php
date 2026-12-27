<?php

declare(strict_types=1);

use App\Database\Migrations\UpdaterProcessBindings;
use App\Database\Migrations\WgwMigration;
use App\Services\Calendars\CalendarObjectFacts;
use App\Services\Contacts\CardKindIndex;
use Illuminate\Database\Schema\Blueprint;

/**
 * Lookups that used to scan raw calendar and card data with LIKE (#3036).
 *
 * `calendarobject_facts` holds, per calendar object, a hash of what other
 * features look up: that it has an alarm, the Meet room it links to, and the
 * UID of each component. `calendarobject_fact_state` records the etag the
 * facts were read from, so a reader can find objects written since and
 * bring them up to date, whichever code path wrote them. `card_kinds` does
 * the same for the kind of each vCard. Existing rows are filled here.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('calendarobject_fact_state')) {
            $this->wgw()->create('calendarobject_fact_state', function (Blueprint $table): void {
                $table->unsignedBigInteger('calendarobject_id')->primary();
                $table->string('etag', 64);
            });
        }
        if (! $this->wgwHasTable('calendarobject_facts')) {
            $this->wgw()->create('calendarobject_facts', function (Blueprint $table): void {
                $table->id();
                $table->unsignedBigInteger('calendarobject_id');
                $table->string('kind', 16);
                $table->char('value_hash', 64);
                $table->index(['kind', 'value_hash']);
                // One row per fact: overlapping refreshes cannot double it.
                $table->unique(['calendarobject_id', 'kind', 'value_hash']);
            });
        }
        if (! $this->wgwHasTable('card_kinds')) {
            $this->wgw()->create('card_kinds', function (Blueprint $table): void {
                $table->unsignedBigInteger('card_id')->primary();
                $table->string('etag', 64);
                // RFC 6350 allows x-name kinds, so the column takes any length.
                $table->string('kind', 255)->nullable();
            });
        }

        // An older release's updater may run this in its own process.
        UpdaterProcessBindings::ensure(app());

        // Filled through the index itself, so the backfill and later reads
        // agree on what a fact is. Each refresh reads the whole backlog.
        if ($this->wgwHasTable('calendarobjects')) {
            app(CalendarObjectFacts::class)->refresh();
        }
        if ($this->wgwHasTable('cards')) {
            app(CardKindIndex::class)->refresh();
        }
    }

    public function down(): void
    {
        $this->wgw()->dropIfExists('card_kinds');
        $this->wgw()->dropIfExists('calendarobject_facts');
        $this->wgw()->dropIfExists('calendarobject_fact_state');
    }
};
