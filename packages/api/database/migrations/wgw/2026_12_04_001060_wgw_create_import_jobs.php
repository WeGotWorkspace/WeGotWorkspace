<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * Import queue (#2388, urn:wgw:jmap:import): one job per principal, and one
 * row per item of the uploaded file with its byte range. The file itself stays
 * in the envelope blob store; a step reads only the ranges it imports.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('import_jobs')) {
            $this->wgw()->create('import_jobs', function (Blueprint $table): void {
                $table->id();
                $table->string('job_id', 64)->unique();
                // One job per principal: a new one replaces the previous.
                $table->string('username', 255)->unique();
                $table->string('kind', 32);
                $table->string('target_id', 255);
                $table->string('blob_id', 64);
                $table->unsignedInteger('item_count');
                // Number of items already handled; the server cursor is the truth.
                $table->unsignedInteger('item_cursor')->default(0);
                $table->unsignedInteger('created_count')->default(0);
                $table->unsignedInteger('already_there_count')->default(0);
                $table->unsignedInteger('too_large_count')->default(0);
                $table->unsignedInteger('failed_count')->default(0);
                // First few failures: [{index, code, message}].
                $table->text('first_errors')->nullable();
                $table->string('status', 16)->default('open');
                $table->timestamp('expires_at');
                $table->timestamps();

                $table->index('expires_at');
                $table->index(['username', 'blob_id', 'status']);
            });
        }

        if (! $this->wgwHasTable('import_job_items')) {
            $this->wgw()->create('import_job_items', function (Blueprint $table): void {
                $table->id();
                $table->string('job_id', 64);
                $table->unsignedInteger('seq');
                $table->unsignedBigInteger('byte_offset');
                $table->unsignedBigInteger('byte_length');

                $table->unique(['job_id', 'seq']);
            });
        }
    }

    public function down(): void
    {
        $this->wgw()->dropIfExists('import_job_items');
        $this->wgw()->dropIfExists('import_jobs');
    }
};
