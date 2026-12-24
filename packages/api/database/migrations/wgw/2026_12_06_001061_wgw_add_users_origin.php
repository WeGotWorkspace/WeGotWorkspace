<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * `users.origin` (Epic #2569, chunk C): `local` for every account that exists
 * today, `federated` for the row the host creates per person who signs in from
 * another workspace. The default keeps every existing row local.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if ($this->wgwHasTable('users') && ! $this->wgwHasColumn('users', 'origin')) {
            $this->wgw()->table('users', function (Blueprint $table): void {
                $table->string('origin', 16)->default('local');
            });
        }
    }

    public function down(): void
    {
        if ($this->wgwHasTable('users') && $this->wgwHasColumn('users', 'origin')) {
            $this->wgw()->table('users', function (Blueprint $table): void {
                $table->dropColumn('origin');
            });
        }
    }
};
