<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * A pending email invitation whose link was handed to the inviter (this instance could not send
 * mail) instead of mailed. Accepting such a link must never sign in as a guest that already exists
 * for the address: the inviter holds the link and is not that person. Existing rows count as
 * mailed; a link handed out before this column cannot be told apart.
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
