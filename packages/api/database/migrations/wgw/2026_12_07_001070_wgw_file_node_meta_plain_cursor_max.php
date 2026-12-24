<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;

/**
 * The FileNode state carries an encrypted sequence (#2584). A plain `<seq>.<scopeHash>` cursor from
 * an older server is still accepted, but only up to the sequence at the moment of this upgrade:
 * above it a plain number would tell a caller whether it passed the live counter. Cursors that
 * clients hold from before the upgrade are all at or below it, so none of them resyncs.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('jmap_file_node_meta')) {
            return;
        }

        if (! $this->wgwHasColumn('jmap_file_node_meta', 'plain_cursor_max')) {
            $this->wgw()->table('jmap_file_node_meta', function (Blueprint $table): void {
                $table->unsignedBigInteger('plain_cursor_max')->default(0);
            });
            DB::connection('wgw')->table('jmap_file_node_meta')->update(['plain_cursor_max' => DB::raw('seq')]);
        }
    }

    public function down(): void
    {
        if ($this->wgwHasTable('jmap_file_node_meta') && $this->wgwHasColumn('jmap_file_node_meta', 'plain_cursor_max')) {
            $this->wgw()->table('jmap_file_node_meta', function (Blueprint $table): void {
                $table->dropColumn('plain_cursor_max');
            });
        }
    }
};
