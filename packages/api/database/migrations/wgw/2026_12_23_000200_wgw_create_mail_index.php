<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * The per-account mail index (#401 chunk E): folders, threads, message rows
 * and a change log, so JMAP `/changes` and `threadId` are honest. No bodies
 * and no attachment bytes: a message row holds ids, flags, the envelope and a
 * 256-character preview. Every row belongs to one `mail_accounts` row and is
 * removed with it.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('mail_mailboxes')) {
            $this->wgw()->create('mail_mailboxes', function (Blueprint $table): void {
                $table->id();
                $table->unsignedBigInteger('account_id')->index();
                $table->string('imap_name', 1000);
                $table->string('name_hash', 40);
                $table->string('name', 255);
                $table->unsignedBigInteger('parent_id')->nullable();
                $table->string('role', 16)->nullable();
                $table->unsignedInteger('sort_order')->default(0);
                $table->unsignedBigInteger('uidvalidity')->nullable();
                $table->unsignedBigInteger('uidnext')->nullable();
                $table->unsignedBigInteger('highest_modseq')->nullable();
                $table->unsignedBigInteger('lowest_indexed_uid')->nullable();
                $table->boolean('fully_indexed')->default(false);
                $table->unsignedInteger('total_emails')->default(0);
                $table->unsignedInteger('unread_emails')->default(0);
                $table->unsignedBigInteger('synced_at')->nullable();
                $table->unique(['account_id', 'name_hash']);
            });
        }
        if (! $this->wgwHasTable('mail_threads')) {
            $this->wgw()->create('mail_threads', function (Blueprint $table): void {
                $table->id();
                $table->unsignedBigInteger('account_id');
                $table->string('thread_key', 40);
                $table->unique(['account_id', 'thread_key']);
            });
        }
        if (! $this->wgwHasTable('mail_messages')) {
            $this->wgw()->create('mail_messages', function (Blueprint $table): void {
                $table->id();
                $table->unsignedBigInteger('account_id');
                $table->unsignedBigInteger('mailbox_id');
                $table->unsignedBigInteger('uid');
                $table->unsignedBigInteger('thread_id')->index();
                $table->string('message_id', 255)->nullable();
                $table->text('in_reply_to')->nullable();
                $table->text('references')->nullable();
                $table->text('subject')->nullable();
                $table->text('from_json')->nullable();
                $table->text('to_json')->nullable();
                $table->text('cc_json')->nullable();
                $table->text('bcc_json')->nullable();
                $table->text('reply_to_json')->nullable();
                $table->unsignedBigInteger('sent_at')->nullable();
                $table->unsignedBigInteger('received_at');
                $table->unsignedBigInteger('size')->default(0);
                $table->text('keywords')->nullable();
                $table->unsignedBigInteger('modseq')->nullable();
                $table->boolean('has_attachment')->default(false);
                $table->string('preview', 1024)->nullable();
                $table->text('search_text')->nullable();
                $table->unique(['mailbox_id', 'uid']);
                $table->index(['account_id', 'received_at']);
                $table->index(['account_id', 'message_id']);
            });
        }
        if (! $this->wgwHasTable('mail_changes')) {
            $this->wgw()->create('mail_changes', function (Blueprint $table): void {
                $table->id();
                $table->unsignedBigInteger('account_id');
                $table->unsignedBigInteger('seq');
                $table->string('type', 8);
                $table->unsignedBigInteger('object_id');
                $table->string('kind', 1);
                $table->index(['account_id', 'seq']);
            });
        }
    }

    public function down(): void
    {
        foreach (['mail_changes', 'mail_messages', 'mail_threads', 'mail_mailboxes'] as $table) {
            $this->wgw()->dropIfExists($table);
        }
    }
};
