<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use App\Services\Identity\UniqueEmailEnforcer;
use Illuminate\Support\Facades\Log;

/**
 * Unique email (#2508): normalizes `principals.email`, resolves duplicates by role
 * (org admin over team admin over member, ties to the lowest `users.id`) and adds
 * `uniq_principals_email`.
 *
 * Never throws: an upgrade must not halt on this. A failed index is logged and
 * retried by `WgwSchemaMigrator::migrate()` and `wgw:email:enforce-unique`.
 */
return new class extends WgwMigration
{
    /** MySQL ends a transaction at ALTER TABLE; keep the index step outside one. */
    public $withinTransaction = false;

    public function up(): void
    {
        try {
            app(UniqueEmailEnforcer::class)->enforce();
        } catch (Throwable $e) {
            Log::warning('Unique email step failed and was skipped: '.$e->getMessage());
        }
    }

    public function down(): void
    {
        if ($this->wgw()->hasIndex('principals', UniqueEmailEnforcer::INDEX)) {
            $this->wgw()->table('principals', function ($table): void {
                $table->dropUnique(UniqueEmailEnforcer::INDEX);
            });
        }
    }
};
