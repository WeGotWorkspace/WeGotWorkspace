<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * Version history for text files (Epic #2399, spec § Data model). Blobs live
 * on the wgw_data disk under versions/<documentId>/; `blob_key` is the source
 * of truth, so an adopt rewrites `document_id` and never moves a blob.
 * `file_version_swaps` is the save swap ledger (rows live 10 minutes).
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('file_versions')) {
            $this->wgw()->create('file_versions', function (Blueprint $table): void {
                $table->id();
                $table->char('version_id', 26)->unique();
                $table->string('document_id', 64);
                $table->char('parent_version_id', 26)->nullable();
                $table->char('merge_parent_version_id', 26)->nullable();
                // Per-document storage order, set at seal; null while the head is open.
                $table->integer('seq')->nullable();
                $table->string('kind', 16);
                $table->string('blob_key', 255)->nullable();
                $table->char('content_sha256', 64);
                $table->unsignedBigInteger('size_bytes');
                $table->unsignedBigInteger('stored_bytes')->default(0);
                $table->timestamp('opened_at')->nullable();
                $table->timestamp('last_write_at')->nullable();
                $table->timestamp('sealed_at')->nullable();
                $table->timestamp('client_time')->nullable();
                $table->timestamp('effective_time')->nullable();
                $table->text('saved_by')->nullable();
                $table->text('edited_by')->nullable();
                $table->string('name', 200)->nullable();
                $table->string('label', 32)->nullable();
                $table->char('restored_from_version_id', 26)->nullable();
                $table->boolean('gap_after')->default(false);
                $table->boolean('pending_merge')->default(false);
                $table->unsignedBigInteger('observed_size')->nullable();
                $table->unsignedBigInteger('observed_mtime')->nullable();
                $table->char('client_checkpoint_id', 26)->nullable();
                $table->text('meta')->nullable();
                $table->timestamps();

                $table->unique(['document_id', 'seq'], 'uq_file_versions_doc_seq');
                $table->unique(['document_id', 'client_checkpoint_id'], 'uq_file_versions_doc_checkpoint');
                $table->index(['document_id', 'effective_time'], 'idx_file_versions_doc_time');
            });
        }
        if (! $this->wgwHasTable('file_version_swaps')) {
            $this->wgw()->create('file_version_swaps', function (Blueprint $table): void {
                $table->id();
                $table->char('path_key_hash', 64);
                $table->text('path_key');
                $table->string('document_id', 64);
                $table->timestamp('created_at')->nullable();
                $table->index('path_key_hash', 'idx_file_version_swaps_path');
                $table->index('created_at', 'idx_file_version_swaps_created');
            });
        }
    }

    public function down(): void
    {
        $this->wgw()->dropIfExists('file_version_swaps');
        $this->wgw()->dropIfExists('file_versions');
    }
};
