<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * Relying-party layer tables (Epic #2569, chunk A).
 *
 * `oidc_flows`: one row per authorization request. The flow id lives only in
 * the browser cookie and is stored as a SHA-256 hash; `consumed_at` is set by
 * one conditional update, so a flow runs once.
 *
 * `oidc_issuers`: one row per approved issuer with its discovery document and
 * key set. The `*_claimed_at` columns are the durable rate limit for outbound
 * refetches: a refetch must win a conditional update first, so PHP-FPM
 * resetting process memory cannot lift the cap.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('oidc_flows')) {
            $this->wgw()->create('oidc_flows', function (Blueprint $table): void {
                $table->id();
                $table->string('flow_hash', 64)->unique('uniq_oidc_flows_hash');
                $table->string('purpose', 32);
                $table->string('issuer', 255);
                $table->string('client_id', 768);
                $table->string('redirect_uri', 768);
                $table->string('client_auth', 24);
                $table->string('state', 64);
                $table->string('nonce', 64);
                $table->text('code_verifier');
                $table->text('context');
                $table->integer('max_age')->nullable();
                $table->timestamp('created_at', 6);
                $table->timestamp('expires_at', 6)->index('idx_oidc_flows_expires');
                $table->timestamp('consumed_at', 6)->nullable();
            });
        }

        if (! $this->wgwHasTable('oidc_issuers')) {
            $this->wgw()->create('oidc_issuers', function (Blueprint $table): void {
                $table->id();
                $table->string('issuer', 255)->unique('uniq_oidc_issuers_issuer');
                $table->mediumText('metadata')->nullable();
                $table->timestamp('metadata_fetched_at', 6)->nullable();
                $table->timestamp('metadata_claimed_at', 6)->nullable();
                $table->mediumText('jwks')->nullable();
                $table->timestamp('jwks_fetched_at', 6)->nullable();
                $table->timestamp('jwks_claimed_at', 6)->nullable();
                $table->timestamp('created_at', 6);
            });
        }
    }

    public function down(): void
    {
        $this->wgw()->dropIfExists('oidc_flows');
        $this->wgw()->dropIfExists('oidc_issuers');
    }
};
