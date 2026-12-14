<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * Invited external guests (Epic #2840, chunk A): the email of a `gst-` user and the
 * sign-in links sent to it. Tables only: until an invitation is accepted (chunk C) no
 * row exists, so an instance sees no difference.
 *
 * - `guest_identities.email_normalized` is unique: one guest per address, however many
 *   people invite it. It never goes into `principals.email`, so a guest takes no local
 *   email slot and email never links a guest to a local or federated account.
 * - `guest_sign_in_links.token_hash` is the sha256 of a 256-bit token. `used_at` is set
 *   by one conditional update, so a link signs in once.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('guest_identities')) {
            $this->wgw()->create('guest_identities', function (Blueprint $table): void {
                $table->id();
                $table->string('username', 63)->unique();
                $table->string('email_normalized', 320)->unique();
                $table->string('display_name', 64);
                $table->string('invited_by', 255);
                $table->string('state', 16)->default('active');
                $table->timestamp('created_at')->nullable();
                $table->timestamp('last_sign_in_at')->nullable();
                $table->char('last_sign_in_ip_hash', 64)->nullable();
            });
        }

        if (! $this->wgwHasTable('guest_sign_in_links')) {
            $this->wgw()->create('guest_sign_in_links', function (Blueprint $table): void {
                $table->id();
                $table->char('token_hash', 64)->unique();
                $table->string('username', 63);
                $table->timestamp('created_at')->nullable();
                $table->timestamp('expires_at');
                $table->timestamp('used_at')->nullable();
                $table->index(['username', 'used_at']);
            });
        }
    }

    public function down(): void
    {
        $this->wgw()->dropIfExists('guest_sign_in_links');
        $this->wgw()->dropIfExists('guest_identities');
    }
};
