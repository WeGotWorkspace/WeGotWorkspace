<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * A user's mail signatures (#401), the JMAP type `MailSignature`: the same on every device.
 * Each names the mailboxes it is for by owner (`user`, `team:{slug}`) in `owners`, not by
 * JMAP account id, so a mailbox connected again keeps its signatures. `version` rises on
 * every update and feeds the JMAP state.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('mail_signatures')) {
            $this->wgw()->create('mail_signatures', function (Blueprint $table): void {
                $table->id();
                $table->string('username', 255)->index();
                $table->string('name', 255);
                $table->text('text');
                $table->unsignedInteger('sort_order');
                $table->text('owners');
                $table->unsignedBigInteger('version');
                $table->unsignedBigInteger('created_at');
                $table->unsignedBigInteger('updated_at');
            });
        }
    }

    public function down(): void
    {
        $this->wgw()->dropIfExists('mail_signatures');
    }
};
