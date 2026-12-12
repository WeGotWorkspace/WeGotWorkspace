<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * Public availability link "Busy only" choice (#2404, revision 2026-12-12).
 * False (the default) is busy only; true follows the owner's per-calendar
 * detail choices, as Teammates see them.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('calendar_availability_links') || $this->wgwHasColumn('calendar_availability_links', 'follow_details')) {
            return;
        }

        $this->wgw()->table('calendar_availability_links', function (Blueprint $table): void {
            $table->boolean('follow_details')->default(false);
        });
    }

    public function down(): void
    {
        if (! $this->wgwHasTable('calendar_availability_links') || ! $this->wgwHasColumn('calendar_availability_links', 'follow_details')) {
            return;
        }

        $this->wgw()->table('calendar_availability_links', function (Blueprint $table): void {
            $table->dropColumn('follow_details');
        });
    }
};
