<?php

declare(strict_types=1);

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
                $table->index('calendarobject_id');
            });
        }
        if (! $this->wgwHasTable('card_kinds')) {
            $this->wgw()->create('card_kinds', function (Blueprint $table): void {
                $table->unsignedBigInteger('card_id')->primary();
                $table->string('etag', 64);
                $table->string('kind', 16)->nullable();
            });
        }

        if ($this->wgwHasTable('calendarobjects')) {
            $facts = app(CalendarObjectFacts::class);
            while ($facts->refresh() > 0) {
                // refresh() drains every object without facts; a second call finds any written meanwhile.
            }
        }
        if ($this->wgwHasTable('cards')) {
            $kinds = app(CardKindIndex::class);
            while ($kinds->refresh() > 0) {
                // refresh() drains every card without a kind row; a second call finds any written meanwhile.
            }
        }
    }

    public function down(): void
    {
        $this->wgw()->dropIfExists('card_kinds');
        $this->wgw()->dropIfExists('calendarobject_facts');
        $this->wgw()->dropIfExists('calendarobject_fact_state');
    }
};
