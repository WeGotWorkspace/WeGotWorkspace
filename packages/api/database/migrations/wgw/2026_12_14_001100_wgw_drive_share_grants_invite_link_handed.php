<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;

/**
 * A pending email invitation whose link was handed to the inviter (this instance could not send
 * mail) instead of mailed. Accepting such a link must never sign in as a guest that already exists
 * for the address: the inviter holds the link and is not that person. A link handed out before this
 * column cannot be told apart from a mailed one, so every pending email invitation counts as handed:
 * an existing guest still gets the share when it is opened, but is never signed in by it.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if ($this->wgwHasTable('drive_share_grants') && ! $this->wgwHasColumn('drive_share_grants', 'invite_link_handed')) {
            $this->wgw()->table('drive_share_grants', function (Blueprint $table): void {
                $table->boolean('invite_link_handed')->default(false);
            });
        }
        if ($this->wgwHasColumn('drive_share_grants', 'invite_link_handed')) {
            DB::connection('wgw')->table('drive_share_grants')
                ->where('grantee_type', 'email')
                ->where('status', 'pending')
                ->update(['invite_link_handed' => true]);
        }
    }

    public function down(): void
    {
        if ($this->wgwHasColumn('drive_share_grants', 'invite_link_handed')) {
            $this->wgw()->table('drive_share_grants', function (Blueprint $table): void {
                $table->dropColumn('invite_link_handed');
            });
        }
    }
};
