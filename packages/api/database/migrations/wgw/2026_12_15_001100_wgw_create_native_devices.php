<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * Sign-in of native clients. `native_devices` names a refresh-token family (its id) after
 * the device that holds it; `native_auth_codes` holds single-use authorization codes, as a
 * hash. Nobody is signed out: browser families have no device row.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('native_devices')) {
            $this->wgw()->create('native_devices', function (Blueprint $table): void {
                $table->string('id', 26)->primary();
                $table->string('username', 255);
                $table->string('client_id', 64);
                $table->string('label', 255);
                $table->unsignedBigInteger('created_at');
                $table->unsignedBigInteger('last_used_at');
                $table->index('username', 'idx_native_devices_username');
            });
        }

        if (! $this->wgwHasTable('native_auth_codes')) {
            $this->wgw()->create('native_auth_codes', function (Blueprint $table): void {
                $table->char('code_hash', 64)->primary();
                $table->string('username', 255);
                $table->string('client_id', 64);
                $table->string('redirect_uri', 255);
                $table->string('code_challenge', 64);
                $table->string('label', 255);
                $table->unsignedInteger('access_token_epoch');
                $table->unsignedBigInteger('expires_at');
                $table->unsignedBigInteger('consumed_at')->nullable();
                $table->string('device_id', 26)->nullable();
                $table->unsignedBigInteger('replayed_at')->nullable();
                $table->index('expires_at', 'idx_native_auth_codes_expires');
                $table->index('username', 'idx_native_auth_codes_username');
            });
        }
    }

    public function down(): void
    {
        $this->wgw()->dropIfExists('native_auth_codes');
        $this->wgw()->dropIfExists('native_devices');
    }
};
