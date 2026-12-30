<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use App\Services\Jmap\FileShares\FileShareState;
use Illuminate\Database\Schema\Blueprint;

/**
 * FileShare/changes snapshots (#3223). The FileShare state is a digest of the shares a user
 * owns and the shares granted to them, each with a version. A state handed to a client is
 * kept here with its versions, so FileShare/changes can diff against it. A digest that is
 * no longer here answers `cannotCalculateChanges` and the client reads everything again.
 * Only the newest rows per user are kept ({@see FileShareState}).
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if ($this->wgwHasTable('jmap_file_share_states')) {
            return;
        }

        $this->wgw()->create('jmap_file_share_states', function (Blueprint $table): void {
            $table->id();
            $table->string('username', 255);
            $table->string('state', 64);
            $table->longText('versions');
            $table->timestamp('created_at')->nullable();

            $table->unique(['username', 'state']);
        });
    }

    public function down(): void
    {
        $this->wgw()->dropIfExists('jmap_file_share_states');
    }
};
