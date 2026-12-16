<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * Direct messages between a Team member and a Project collaborator (Epic #2841).
 *
 * A collaborator has no principal, so the DM collection stays the member's own and this row
 * opens it to the collaborator. The grant is read together with the collaborator's Project
 * grants: it counts only while the collaborator still works on a Project of one of the owner's
 * Teams. The auto-increment `id` doubles as the grant version for push state.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('project_dm_grants')) {
            $this->wgw()->create('project_dm_grants', function (Blueprint $table): void {
                $table->id();
                $table->unsignedBigInteger('calendar_id');
                $table->string('owner_username', 63);
                $table->string('username', 63);
                $table->timestamp('created_at')->nullable();
                $table->unique(['calendar_id', 'username']);
                $table->index('username');
            });
        }
    }

    public function down(): void
    {
        $this->wgw()->dropIfExists('project_dm_grants');
    }
};
