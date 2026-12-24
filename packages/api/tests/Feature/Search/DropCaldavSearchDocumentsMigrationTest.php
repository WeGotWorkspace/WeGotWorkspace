<?php

declare(strict_types=1);

namespace Tests\Feature\Search;

use Illuminate\Support\Facades\DB;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Existing installs lose the search copies of their calendar objects (#3035);
 * file and contact rows stay.
 */
final class DropCaldavSearchDocumentsMigrationTest extends WgwDatabaseTestCase
{
    public function test_it_deletes_caldav_rows_and_their_terms_and_keeps_the_rest(): void
    {
        // More than one delete chunk of 500, so the loop runs twice.
        for ($i = 0; $i < 501; $i++) {
            $this->document('caldav', 'bob|default|event-'.$i.'.ics', 'secret agenda '.$i);
        }
        $file = $this->document('file', 'users/bob/plan.md', 'plan');
        $card = $this->document('carddav', 'bob|default|ann.vcf', 'Ann');

        $migration = require base_path('database/migrations/wgw/2026_12_22_001100_wgw_drop_caldav_search_documents.php');
        $migration->up();

        $db = DB::connection('wgw');
        $this->assertSame(0, $db->table('search_documents')->where('source_type', 'caldav')->count());
        $this->assertSame([$file, $card], $db->table('search_documents')->orderBy('id')->pluck('id')->map(static fn ($id): int => (int) $id)->all());
        $this->assertSame(0, $db->table('search_terms')->where('token', 'secret')->count());
        $this->assertSame(2, $db->table('search_terms')->count());
    }

    private function document(string $type, string $key, string $token): int
    {
        $db = DB::connection('wgw');
        $id = (int) $db->table('search_documents')->insertGetId([
            'source_type' => $type,
            'source_key' => $key,
            'title' => $token,
            'created_at' => '2026-12-01T00:00:00+00:00',
            'updated_at' => '2026-12-01T00:00:00+00:00',
        ]);
        $db->table('search_terms')->insert([
            'document_id' => $id,
            'token' => explode(' ', $token)[0],
            'field' => 'title',
            'weight' => 1,
            'created_at' => '2026-12-01T00:00:00+00:00',
            'updated_at' => '2026-12-01T00:00:00+00:00',
        ]);

        return $id;
    }
}
