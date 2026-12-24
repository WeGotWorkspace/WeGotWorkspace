<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * Home workspace as identity provider (Epic #2569, chunk B).
 *
 * Tables only; nothing here is reachable until the admin switch is on.
 *
 * - `users.federation_uid`: random per-user ULID, created lazily, source of the pairwise `sub`.
 * - `federation_clients`: manual clients (client id looked up here, never fetched).
 * - `federation_client_metadata`: validated client metadata documents of https client ids.
 * - `federation_fetch_attempts`: durable per-origin fetch counter (PHP-FPM keeps no process state).
 * - `federation_grants`: one consent of one person for one client.
 * - `federation_auth_codes`: single-use authorization codes (hashed).
 * - `federation_refresh_tokens`: hashed, rotating refresh tokens of a grant.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if ($this->wgwHasTable('users') && ! $this->wgwHasColumn('users', 'federation_uid')) {
            $this->wgw()->table('users', function (Blueprint $table): void {
                $table->string('federation_uid', 26)->nullable();
            });
            $this->wgw()->table('users', function (Blueprint $table): void {
                $table->unique('federation_uid', 'uniq_users_federation_uid');
            });
        }

        if (! $this->wgwHasTable('federation_clients')) {
            $this->wgw()->create('federation_clients', function (Blueprint $table): void {
                $table->string('client_id', 64)->primary();
                $table->string('name', 255);
                $table->string('secret_hash', 255)->nullable();
                $table->text('redirect_uris');
                $table->text('post_logout_redirect_uris')->nullable();
                $table->string('backchannel_logout_uri', 2048)->nullable();
                $table->string('origin', 255);
                $table->timestamp('created_at');
            });
        }

        if (! $this->wgwHasTable('federation_client_metadata')) {
            $this->wgw()->create('federation_client_metadata', function (Blueprint $table): void {
                $table->char('client_hash', 64)->primary();
                $table->string('client_id', 768);
                $table->string('origin', 255);
                $table->string('name', 255);
                $table->text('redirect_uris');
                $table->text('post_logout_redirect_uris')->nullable();
                $table->string('backchannel_logout_uri', 2048)->nullable();
                $table->timestamp('fetched_at');
            });
        }

        if (! $this->wgwHasTable('federation_fetch_attempts')) {
            $this->wgw()->create('federation_fetch_attempts', function (Blueprint $table): void {
                $table->id();
                $table->char('origin_hash', 64);
                $table->timestamp('attempted_at');
                $table->index(['origin_hash', 'attempted_at'], 'idx_federation_fetch_origin');
            });
        }

        if (! $this->wgwHasTable('federation_grants')) {
            $this->wgw()->create('federation_grants', function (Blueprint $table): void {
                $table->string('id', 26)->primary();
                $table->string('username', 255);
                $table->char('client_hash', 64);
                $table->string('client_id', 768);
                $table->string('host_origin', 255);
                $table->string('client_name', 255);
                $table->text('scopes')->nullable();
                $table->string('last_sid', 26)->nullable();
                $table->unsignedBigInteger('last_auth_time')->nullable();
                $table->text('last_amr')->nullable();
                $table->timestamp('first_used_at')->nullable();
                $table->timestamp('last_used_at')->nullable();
                $table->timestamp('revoked_at')->nullable();
                $table->timestamp('created_at');
                $table->index(['username', 'client_hash'], 'idx_federation_grants_user_client');
            });
        }

        if (! $this->wgwHasTable('federation_auth_codes')) {
            $this->wgw()->create('federation_auth_codes', function (Blueprint $table): void {
                $table->char('code_hash', 64)->primary();
                $table->string('grant_id', 26);
                $table->string('username', 255);
                $table->string('client_id', 768);
                $table->string('redirect_uri', 2048);
                $table->string('code_challenge', 64);
                $table->string('nonce', 512)->nullable();
                $table->string('scope', 255);
                $table->string('sid', 26);
                $table->unsignedBigInteger('auth_time');
                $table->string('amr', 64);
                $table->unsignedBigInteger('expires_at');
                $table->unsignedBigInteger('consumed_at')->nullable();
                $table->index('grant_id', 'idx_federation_auth_codes_grant');
                $table->index('expires_at', 'idx_federation_auth_codes_expires');
            });
        }

        if (! $this->wgwHasTable('federation_refresh_tokens')) {
            $this->wgw()->create('federation_refresh_tokens', function (Blueprint $table): void {
                $table->char('token_hash', 64)->primary();
                $table->string('grant_id', 26);
                $table->unsignedInteger('seq');
                $table->unsignedBigInteger('presented_at')->nullable();
                $table->unsignedBigInteger('superseded_at')->nullable();
                $table->unsignedBigInteger('expires_at');
                $table->unsignedBigInteger('revoked_at')->nullable();
                $table->unique(['grant_id', 'seq'], 'uniq_federation_refresh_grant_seq');
            });
        }
    }

    public function down(): void
    {
        foreach ([
            'federation_refresh_tokens',
            'federation_auth_codes',
            'federation_grants',
            'federation_fetch_attempts',
            'federation_client_metadata',
            'federation_clients',
        ] as $table) {
            $this->wgw()->dropIfExists($table);
        }
        if ($this->wgwHasTable('users') && $this->wgwHasColumn('users', 'federation_uid')) {
            $this->wgw()->table('users', function (Blueprint $table): void {
                $table->dropUnique('uniq_users_federation_uid');
            });
            $this->wgw()->table('users', function (Blueprint $table): void {
                $table->dropColumn('federation_uid');
            });
        }
    }
};
