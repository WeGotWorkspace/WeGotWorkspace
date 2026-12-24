<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * The Drive folder a mailbox saves attachments into (#401):
 * `mail_accounts.drive_folder_id`, the FileNode id of that folder in the
 * mailbox's own Drive. Null, or a folder that no longer qualifies, means the
 * default "Mail attachments" folder.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasColumn('mail_accounts', 'drive_folder_id')) {
            $this->wgw()->table('mail_accounts', function (Blueprint $table): void {
                $table->string('drive_folder_id', 64)->nullable();
            });
        }
    }

    public function down(): void
    {
        if ($this->wgwHasColumn('mail_accounts', 'drive_folder_id')) {
            $this->wgw()->table('mail_accounts', function (Blueprint $table): void {
                $table->dropColumn('drive_folder_id');
            });
        }
    }
};
