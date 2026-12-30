<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use App\Services\Mail\Index\MailPreviewRepair;

/**
 * Mail list previews could show a sender's CSS or markup (#401). Marks those rows (preview
 * NULL); the fetcher's index turn makes them again from the server, a slice at a time.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('mail_messages')) {
            return;
        }
        app(MailPreviewRepair::class)->markSuspects();
    }

    public function down(): void
    {
        // Data migration: previews made again stay.
    }
};
