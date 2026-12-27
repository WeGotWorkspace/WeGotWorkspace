<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use App\Services\Notify\NotificationReferencesRewrite;
use App\Services\Notify\NotificationViews;

/**
 * Notification rows point to their source instead of copying its text
 * (#3034). Rows written before then are rewritten in place, in chunks by id:
 * each keeps only the references its kind's source reads (recovered from
 * `tag`, `navigate` and the stored facts where the row did not store them),
 * the kind's neutral line as title and no body. A row whose references
 * cannot be recovered keeps only the neutral line. Rows already in that
 * shape are left alone, so the migration can run again.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('notifications')) {
            return;
        }
        // The previous release's updater runs new migrations in its own
        // process, which never registered the new provider's bindings.
        if (! app()->bound(NotificationViews::class)) {
            NotificationViews::register(app());
        }
        app(NotificationReferencesRewrite::class)->run();
    }

    /**
     * One-way: the copied text is gone and cannot be restored. Rewritten rows
     * stay valid for an older build, which shows their neutral line.
     */
    public function down(): void {}
};
