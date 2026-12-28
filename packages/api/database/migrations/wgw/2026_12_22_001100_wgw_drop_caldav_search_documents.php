<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Support\Facades\DB;

/**
 * Removes the search copies of calendar objects (#3035). Events, tasks,
 * notes, chat messages and comments are no longer indexed: no screen
 * searches them on the server, and each row kept their text in plain form.
 * Terms are deleted with their document, also where foreign keys are off.
 */
return new class extends WgwMigration
{
    private const DELETE_CHUNK = 500;

    public function up(): void
    {
        if (! $this->wgwHasTable('search_documents')) {
            return;
        }

        $db = DB::connection('wgw');
        $hasTerms = $this->wgwHasTable('search_terms');
        do {
            $ids = $db->table('search_documents')
                ->where('source_type', 'caldav')
                ->orderBy('id')
                ->limit(self::DELETE_CHUNK)
                ->pluck('id')
                ->all();
            if ($ids === []) {
                break;
            }
            if ($hasTerms) {
                $db->table('search_terms')->whereIn('document_id', $ids)->delete();
            }
            $db->table('search_documents')->whereIn('id', $ids)->delete();
        } while (count($ids) === self::DELETE_CHUNK);
    }

    public function down(): void
    {
        // The rows are not restored: nothing reads them.
    }
};
