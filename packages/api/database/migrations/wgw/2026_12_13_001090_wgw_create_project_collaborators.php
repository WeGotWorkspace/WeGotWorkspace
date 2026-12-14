<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * Project collaborators from outside the organization (Epic #2841, chunk A).
 *
 * One row per external person (`origin = guest` or `federated`) whom a team admin added to one
 * Project. The grant is computed on read from this table and `project_resources`; nothing is
 * copied into `calendarinstances`, `groupmembers` or DAV ACLs. The auto-increment `id` doubles as
 * the grant version: a removed and re-added collaborator gets a new id, so a push state that
 * hashes `(project_id, id)` changes on every add and remove.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('project_collaborators')) {
            $this->wgw()->create('project_collaborators', function (Blueprint $table): void {
                $table->id();
                $table->string('project_id', 26);
                $table->string('username', 63);
                $table->string('added_by', 255);
                $table->timestamp('added_at')->nullable();
                $table->unique(['project_id', 'username']);
                $table->index('username');
                $table->foreign('project_id')->references('id')->on('projects')->cascadeOnDelete();
            });
        }
    }

    public function down(): void
    {
        $this->wgw()->dropIfExists('project_collaborators');
    }
};
