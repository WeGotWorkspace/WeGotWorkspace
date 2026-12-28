<?php

declare(strict_types=1);

use App\Database\Migrations\UpdaterProcessBindings;
use App\Database\Migrations\WgwMigration;
use App\Services\Contacts\CardTextIndex;
use Illuminate\Database\Schema\Blueprint;

/**
 * `card_search_text` holds the searchable text of each vCard for the `text`
 * condition of ContactCard/query (#3087), keyed by etag like `card_kinds`.
 * Existing cards are read here.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('card_search_text')) {
            $this->wgw()->create('card_search_text', function (Blueprint $table): void {
                $table->unsignedBigInteger('card_id')->primary();
                $table->string('etag', 64);
                $table->text('search_text')->nullable();
            });
        }

        if ($this->wgwHasTable('cards')) {
            UpdaterProcessBindings::ensure(app());
            app(CardTextIndex::class)->refresh();
        }
    }

    public function down(): void
    {
        $this->wgw()->dropIfExists('card_search_text');
    }
};
