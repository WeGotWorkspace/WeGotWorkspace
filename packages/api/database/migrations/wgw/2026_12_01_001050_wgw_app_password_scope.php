<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * An app password carries a scope (#2511): a set of apps and whose things they reach.
 * `apps` is null for every app, so every existing row signs in exactly as before;
 * otherwise a comma-separated list such as `contacts,calendar`. `owner` is null for
 * everyone's things, `personal` for the person's own, or `group-{slug}` for one Team's.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('app_passwords')) {
            return;
        }

        if (! $this->wgwHasColumn('app_passwords', 'apps')) {
            $this->wgw()->table('app_passwords', function (Blueprint $table): void {
                $table->string('apps', 80)->nullable();
            });
        }

        if (! $this->wgwHasColumn('app_passwords', 'owner')) {
            $this->wgw()->table('app_passwords', function (Blueprint $table): void {
                $table->string('owner', 200)->nullable();
            });
        }
    }

    public function down(): void
    {
        if (! $this->wgwHasTable('app_passwords')) {
            return;
        }

        foreach (['owner', 'apps'] as $column) {
            if ($this->wgwHasColumn('app_passwords', $column)) {
                $this->wgw()->table('app_passwords', function (Blueprint $table) use ($column): void {
                    $table->dropColumn($column);
                });
            }
        }
    }
};
