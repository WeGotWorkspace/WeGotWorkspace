<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('notifications') || $this->wgwHasColumn('notifications', 'group_slug')) {
            return;
        }

        $this->wgw()->table('notifications', function (Blueprint $table): void {
            // The Team (group slug) of the notification's subject; null for DMs, personal
            // items and rows from before this column.
            $table->string('group_slug', 191)->nullable();
        });
    }

    public function down(): void
    {
        if (! $this->wgwHasTable('notifications') || ! $this->wgwHasColumn('notifications', 'group_slug')) {
            return;
        }

        $this->wgw()->table('notifications', function (Blueprint $table): void {
            $table->dropColumn('group_slug');
        });
    }
};
