<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * Move a whole Google Workspace organization (Epic #2930).
 *
 * A run holds the admin's choices; a job is one person (or one shared drive) and one data
 * type, advanced in bounded steps with a cursor so an open tab or a worker can drive it.
 * An item row remembers what a Google item looked like when it was moved, so a second pass
 * skips what did not change and replaces what did.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('google_migration_runs')) {
            $this->wgw()->create('google_migration_runs', function (Blueprint $table): void {
                $table->id();
                $table->string('status', 16);
                $table->unsignedSmallInteger('pass')->default(1);
                $table->string('started_by', 63);
                $table->longText('options');
                $table->timestamp('started_at')->nullable();
                $table->timestamp('finished_at')->nullable();
                $table->timestamps();
            });
        }
        if (! $this->wgwHasTable('google_migration_jobs')) {
            $this->wgw()->create('google_migration_jobs', function (Blueprint $table): void {
                $table->id();
                $table->unsignedBigInteger('run_id');
                $table->string('google_email', 320);
                $table->string('username', 63);
                $table->string('type', 24);
                $table->string('target', 191)->default('');
                $table->string('status', 16);
                $table->longText('cursor')->nullable();
                $table->text('counts')->nullable();
                $table->longText('losses')->nullable();
                $table->text('error')->nullable();
                $table->timestamps();
                $table->index(['run_id', 'status']);
            });
        }
        if (! $this->wgwHasTable('google_migration_items')) {
            $this->wgw()->create('google_migration_items', function (Blueprint $table): void {
                $table->id();
                $table->string('owner', 63);
                $table->string('type', 24);
                $table->string('google_id', 191);
                $table->char('fingerprint', 64);
                $table->string('ref', 1024)->default('');
                $table->timestamps();
                $table->unique(['owner', 'type', 'google_id']);
            });
        }
    }

    public function down(): void
    {
        $this->wgw()->dropIfExists('google_migration_items');
        $this->wgw()->dropIfExists('google_migration_jobs');
        $this->wgw()->dropIfExists('google_migration_runs');
    }
};
