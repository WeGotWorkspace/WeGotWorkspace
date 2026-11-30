<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * parent_family_id links a sign-in session that an installed web app forked
 * from a browser session (POST /auth/fork). Reuse of a stolen token in the
 * parent family then also ends the fork. Existing rows have no parent.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('api_refresh_tokens') || $this->wgwHasColumn('api_refresh_tokens', 'parent_family_id')) {
            return;
        }

        $this->wgw()->table('api_refresh_tokens', function (Blueprint $table): void {
            $table->string('parent_family_id', 26)->nullable();
        });
        $this->wgw()->table('api_refresh_tokens', function (Blueprint $table): void {
            $table->index('parent_family_id', 'idx_api_refresh_parent_family');
        });
    }

    public function down(): void
    {
        if (! $this->wgwHasTable('api_refresh_tokens') || ! $this->wgwHasColumn('api_refresh_tokens', 'parent_family_id')) {
            return;
        }

        $this->wgw()->table('api_refresh_tokens', function (Blueprint $table): void {
            $table->dropIndex('idx_api_refresh_parent_family');
        });
        $this->wgw()->table('api_refresh_tokens', function (Blueprint $table): void {
            $table->dropColumn('parent_family_id');
        });
    }
};
