<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * An app password carries a scope (#2511): a service and an optional collection.
 * Every existing row stays `all` with no collection, so it signs in exactly as
 * before. `collection` holds an address book id, and only with service `carddav`.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('app_passwords')) {
            return;
        }

        if (! $this->wgwHasColumn('app_passwords', 'service')) {
            $this->wgw()->table('app_passwords', function (Blueprint $table): void {
                $table->string('service', 16)->default('all');
            });
        }

        if (! $this->wgwHasColumn('app_passwords', 'collection')) {
            $this->wgw()->table('app_passwords', function (Blueprint $table): void {
                $table->string('collection', 64)->nullable();
            });
        }
    }

    public function down(): void
    {
        if (! $this->wgwHasTable('app_passwords')) {
            return;
        }

        foreach (['collection', 'service'] as $column) {
            if ($this->wgwHasColumn('app_passwords', $column)) {
                $this->wgw()->table('app_passwords', function (Blueprint $table) use ($column): void {
                    $table->dropColumn($column);
                });
            }
        }
    }
};
