<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * Host side of workspace-to-workspace sign-in (Epic #2569, chunk C): the home
 * workspaces this one trusts, the people who came in from them, and the
 * invitations that let them. Tables only, with defaults only: an instance that
 * never configures federation sees no difference.
 *
 * - `partners.live_address` is the address while the partner is not removed and NULL
 *   afterwards, so the unique index allows a removed partner to be added again as a new row.
 * - `federated_identities.subject` is the home's opaque `sub`: case-sensitive, so MariaDB gets
 *   a binary collation on it (SQLite compares bytes already).
 * - `federation_invites.pending_username` is the invited username while the invitation is open and
 *   NULL afterwards, so there is at most one open invitation per person and partner.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('partners')) {
            $this->wgw()->create('partners', function (Blueprint $table): void {
                $table->id();
                $table->string('address', 255);
                $table->string('live_address', 255)->nullable()->unique();
                $table->string('issuer', 255);
                $table->string('status', 16)->default('pending');
                $table->string('registration', 24)->default('metadata_document');
                $table->string('client_id', 255)->nullable();
                $table->text('client_secret_encrypted')->nullable();
                $table->text('discovery');
                $table->string('created_by', 255);
                $table->string('approved_by', 255)->nullable();
                $table->timestamp('created_at')->nullable();
                $table->timestamp('updated_at')->nullable();
                $table->timestamp('approved_at')->nullable();
                $table->timestamp('suspended_at')->nullable();
                $table->timestamp('removed_at')->nullable();
                $table->index('status');
            });
        }

        if (! $this->wgwHasTable('federated_identities')) {
            $binary = in_array($this->wgw()->getConnection()->getDriverName(), ['mysql', 'mariadb'], true);
            $this->wgw()->create('federated_identities', function (Blueprint $table) use ($binary): void {
                $table->id();
                $table->unsignedBigInteger('partner_id');
                $subject = $table->string('subject', 255);
                if ($binary) {
                    $subject->collation('utf8mb4_bin');
                }
                $table->string('username', 255)->unique();
                $table->string('state', 16)->default('active');
                $table->string('home_address', 255)->default('');
                $table->string('home_sid', 255)->nullable();
                $table->text('home_refresh_token')->nullable();
                $table->timestamp('home_checked_at')->nullable();
                $table->timestamp('home_check_attempted_at')->nullable();
                $table->string('amr', 64)->nullable();
                $table->timestamp('auth_time')->nullable();
                $table->unsignedBigInteger('invite_id')->nullable();
                $table->timestamp('created_at')->nullable();
                $table->timestamp('updated_at')->nullable();
                $table->timestamp('last_sign_in_at')->nullable();
                $table->unique(['partner_id', 'subject']);
                $table->index(['partner_id', 'state']);
            });
        }

        if (! $this->wgwHasTable('federation_invites')) {
            $this->wgw()->create('federation_invites', function (Blueprint $table): void {
                $table->id();
                $table->unsignedBigInteger('partner_id');
                $table->string('home_username', 63);
                $table->string('pending_username', 63)->nullable();
                $table->text('team_slugs');
                $table->char('token_hash', 64)->unique();
                $table->string('state', 16)->default('pending');
                $table->string('created_by', 255);
                $table->timestamp('created_at')->nullable();
                $table->timestamp('expires_at');
                $table->timestamp('accepted_at')->nullable();
                $table->timestamp('revoked_at')->nullable();
                $table->unique(['partner_id', 'pending_username']);
                $table->index(['partner_id', 'state']);
            });
        }
    }

    public function down(): void
    {
        $this->wgw()->dropIfExists('federation_invites');
        $this->wgw()->dropIfExists('federated_identities');
        $this->wgw()->dropIfExists('partners');
    }
};
