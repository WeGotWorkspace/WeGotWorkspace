<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * Mail accounts (#401): the user's own IMAP and SMTP account, at most one per
 * user and one per Team (unique owner). Passwords are encrypted at rest and
 * never returned. `jmap_id` is the JMAP account id; it never holds a host or a login.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if ($this->wgwHasTable('mail_accounts')) {
            return;
        }
        $this->wgw()->create('mail_accounts', function (Blueprint $table): void {
            $table->id();
            $table->string('jmap_id', 32)->unique();
            $table->string('owner_type', 8);
            $table->string('owner_id', 191);
            $table->string('display_name', 255);
            $table->string('email', 320);
            $table->string('imap_host', 255);
            $table->unsignedInteger('imap_port');
            $table->string('imap_security', 16);
            $table->string('imap_login', 320);
            $table->text('imap_password_enc');
            $table->string('smtp_host', 255);
            $table->unsignedInteger('smtp_port');
            $table->string('smtp_security', 16);
            $table->string('smtp_login', 320)->nullable();
            $table->text('smtp_password_enc')->nullable();
            $table->string('status', 16)->default('ok');
            $table->string('last_error_code', 32)->nullable();
            $table->string('sent_copy', 8)->default('unknown');
            $table->unsignedBigInteger('last_fetched_at')->nullable();
            $table->unsignedBigInteger('next_fetch_at')->nullable()->index();
            $table->unsignedBigInteger('state_seq')->default(0);
            $table->unsignedBigInteger('created_at');
            $table->unsignedBigInteger('updated_at');
            $table->unique(['owner_type', 'owner_id']);
        });
    }

    public function down(): void
    {
        $this->wgw()->dropIfExists('mail_accounts');
    }
};
