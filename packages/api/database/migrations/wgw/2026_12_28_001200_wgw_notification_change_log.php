<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;

/**
 * A change log for the JMAP `Notification` type, so Notification/changes can
 * say what changed since a state (docs/architecture/notifications.md, "JMAP").
 *
 * The state is the principal's inbox marker (`notification_markers.marker`,
 * already the `Notification` push state). Every write now takes the next
 * marker value as its sequence:
 *
 * - `notifications.modseq`: the sequence of the row's last change;
 *   `notifications.created_modseq`: the sequence it was created at.
 * - `notification_tombstones`: one row per deleted notification, with the
 *   sequence of the delete, so a delete is reported as destroyed.
 * - `notification_markers.pruned_marker`: tombstones up to this sequence are
 *   gone, so a state below it is cannotCalculateChanges.
 *
 * Rows from before have sequence 0. The horizon starts at today's marker:
 * no client held a Notification state it could ask changes for, and a state
 * from before this log cannot be answered.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if ($this->wgwHasTable('notifications') && ! $this->wgwHasColumn('notifications', 'modseq')) {
            $this->wgw()->table('notifications', function (Blueprint $table): void {
                $table->unsignedBigInteger('modseq')->default(0);
                $table->unsignedBigInteger('created_modseq')->default(0);
                $table->index(['principal', 'modseq']);
            });
        }

        if (! $this->wgwHasTable('notification_tombstones')) {
            $this->wgw()->create('notification_tombstones', function (Blueprint $table): void {
                $table->string('id', 26)->primary();
                $table->string('principal', 255);
                $table->unsignedBigInteger('modseq');
                $table->unsignedBigInteger('created_modseq')->default(0);
                $table->timestamp('destroyed_at');
                $table->index(['principal', 'modseq']);
                $table->index('destroyed_at');
            });
        }

        if ($this->wgwHasTable('notification_markers') && ! $this->wgwHasColumn('notification_markers', 'pruned_marker')) {
            $this->wgw()->table('notification_markers', function (Blueprint $table): void {
                $table->unsignedBigInteger('pruned_marker')->default(0);
            });
            DB::connection('wgw')->table('notification_markers')->update(['pruned_marker' => DB::raw('marker')]);
        }
    }

    public function down(): void
    {
        $this->wgw()->dropIfExists('notification_tombstones');
        if ($this->wgwHasTable('notifications') && $this->wgwHasColumn('notifications', 'modseq')) {
            $this->wgw()->table('notifications', function (Blueprint $table): void {
                $table->dropIndex(['principal', 'modseq']);
                $table->dropColumn(['modseq', 'created_modseq']);
            });
        }
        if ($this->wgwHasTable('notification_markers') && $this->wgwHasColumn('notification_markers', 'pruned_marker')) {
            $this->wgw()->table('notification_markers', function (Blueprint $table): void {
                $table->dropColumn('pruned_marker');
            });
        }
    }
};
