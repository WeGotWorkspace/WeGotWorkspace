<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * Folder roles a person chose (#401): which folder is Sent, Drafts, Trash,
 * Junk or Archive when the server's SPECIAL-USE flags and the folder names
 * guess wrong or find nothing.
 *
 * - `mail_accounts.folder_roles`: JSON `{role: imap folder name}`, the choices.
 * - `mail_mailboxes.detected_role`: what the flags and names say, kept apart so
 *   a choice can be undone without asking the IMAP server again. `role` stays
 *   what everything reads: the choice, else the detected role.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasColumn('mail_accounts', 'folder_roles')) {
            $this->wgw()->table('mail_accounts', function (Blueprint $table): void {
                $table->text('folder_roles')->nullable();
            });
        }
        if (! $this->wgwHasColumn('mail_mailboxes', 'detected_role')) {
            $this->wgw()->table('mail_mailboxes', function (Blueprint $table): void {
                $table->string('detected_role', 16)->nullable();
            });
            $this->wgw()->getConnection()->table('mail_mailboxes')->update(['detected_role' => $this->wgw()->getConnection()->raw('role')]);
        }
    }

    public function down(): void
    {
        if ($this->wgwHasColumn('mail_accounts', 'folder_roles')) {
            $this->wgw()->table('mail_accounts', function (Blueprint $table): void {
                $table->dropColumn('folder_roles');
            });
        }
        if ($this->wgwHasColumn('mail_mailboxes', 'detected_role')) {
            $this->wgw()->table('mail_mailboxes', function (Blueprint $table): void {
                $table->dropColumn('detected_role');
            });
        }
    }
};
