<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * Snooze and send later on the server (#401). IMAP has no place for either,
 * so they live next to the index:
 *
 * - `mail_snoozes`: one row per snoozed thread of an account, so every device
 *   and every member of a Team mailbox sees the same snooze. `woken` is set by
 *   the per-minute task once the time has passed and the thread came back.
 * - `mail_scheduled_sends`: a draft to send at `send_at`, keyed by its
 *   Message-ID (the draft keeps its Message-ID when a folder sync gives it a
 *   new row). `state` is pending → sending (claimed) → submitted (the SMTP
 *   server took it) → the row is removed once the draft is filed in Sent.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('mail_snoozes')) {
            $this->wgw()->create('mail_snoozes', function (Blueprint $table): void {
                $table->id();
                $table->unsignedBigInteger('account_id')->index();
                $table->unsignedBigInteger('thread_id')->unique();
                $table->unsignedBigInteger('snoozed_until');
                $table->boolean('woken')->default(false);
                $table->index(['woken', 'snoozed_until']);
            });
        }
        if (! $this->wgwHasTable('mail_scheduled_sends')) {
            $this->wgw()->create('mail_scheduled_sends', function (Blueprint $table): void {
                $table->id();
                $table->unsignedBigInteger('account_id');
                $table->string('message_id', 255);
                $table->string('username', 255);
                $table->unsignedBigInteger('send_at');
                $table->string('state', 16)->default('pending');
                $table->unsignedBigInteger('next_attempt_at');
                $table->unsignedInteger('attempts')->default(0);
                $table->unsignedBigInteger('claimed_at')->nullable();
                $table->string('last_error', 64)->nullable();
                $table->unique(['account_id', 'message_id']);
                $table->index(['state', 'next_attempt_at']);
            });
        }
    }

    public function down(): void
    {
        foreach (['mail_scheduled_sends', 'mail_snoozes'] as $table) {
            $this->wgw()->dropIfExists($table);
        }
    }
};
