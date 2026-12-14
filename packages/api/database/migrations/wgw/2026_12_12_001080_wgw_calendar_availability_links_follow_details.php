<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * Public availability link "Busy only" choice (#2404, revision 2026-12-12).
 * False (the default) is busy only; true follows the owner's per-calendar
 * detail choices, as Teammates see them.
 *
 * The link now needs the owner's Team switch. Rows written before that rule
 * for an owner who is not sharing are deleted, also when the column already
 * exists, so turning sharing on later does not bring an old URL back.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('calendar_availability_links')) {
            return;
        }

        if (! $this->wgwHasColumn('calendar_availability_links', 'follow_details')) {
            $this->wgw()->table('calendar_availability_links', function (Blueprint $table): void {
                $table->boolean('follow_details')->default(false);
            });
        }

        $links = $this->wgw()->getConnection()->table('calendar_availability_links');
        if (! $this->wgwHasTable('calendar_availability_owners')) {
            $links->delete();

            return;
        }

        $links->whereNotExists(function ($query): void {
            $query->selectRaw('1')
                ->from('calendar_availability_owners')
                ->whereColumn('calendar_availability_owners.principal_uri', 'calendar_availability_links.principal_uri')
                ->where('calendar_availability_owners.enabled', true);
        })->delete();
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
