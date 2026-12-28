<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * Incremental collab saves (#2446, chunk A). The base Yjs state stays where
 * it is (the `.{name}.yjs` sidecar, or the Notes and Tasks state row). The
 * log entries and epoch archives are blobs on the data disk under
 * `collab/<documentId>/`; these tables hold their order and the current
 * epoch of each document.
 *
 * `document_id` is a FileNode id (`fn-…`) or a text-fields id
 * (`tf-notes-<objectId>`, `tf-tasks-<objectId>-<uid hash>`).
 * `calendar_object_id` is set for text-fields documents only: deleting the
 * note or task drops its rows in the same transaction (ON DELETE CASCADE).
 *
 * `doc_yjs_state` gains `epoch` and `log_seq`. Null means `e0` and seq 0,
 * so every existing row keeps its meaning.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        $withObjects = $this->wgwHasTable('calendarobjects');

        if (! $this->wgwHasTable('collab_epochs')) {
            $this->wgw()->create('collab_epochs', function (Blueprint $table) use ($withObjects): void {
                $table->string('document_id', 64)->primary();
                $table->string('epoch', 20);
                $table->string('parent', 20)->nullable();
                $table->string('base_etag', 64)->nullable();
                $table->unsignedBigInteger('last_seq')->default(0);
                $table->unsignedBigInteger('compacted_bytes')->nullable();
                $table->unsignedInteger('calendar_object_id')->nullable();
                $table->timestamps();
                $table->index('calendar_object_id');
                if ($withObjects) {
                    $table->foreign('calendar_object_id')->references('id')->on('calendarobjects')->onDelete('cascade');
                }
            });
        }

        if (! $this->wgwHasTable('collab_update_log')) {
            $this->wgw()->create('collab_update_log', function (Blueprint $table) use ($withObjects): void {
                $table->id();
                $table->string('document_id', 64);
                $table->string('epoch', 20);
                $table->unsignedBigInteger('seq');
                $table->unsignedInteger('bytes');
                $table->string('blob_key', 255);
                $table->unsignedInteger('calendar_object_id')->nullable();
                $table->timestamp('created_at')->nullable();
                $table->unique(['document_id', 'epoch', 'seq']);
                $table->index('calendar_object_id');
                if ($withObjects) {
                    $table->foreign('calendar_object_id')->references('id')->on('calendarobjects')->onDelete('cascade');
                }
            });
        }

        if (! $this->wgwHasTable('collab_epoch_archives')) {
            $this->wgw()->create('collab_epoch_archives', function (Blueprint $table) use ($withObjects): void {
                $table->id();
                $table->string('document_id', 64);
                $table->string('epoch', 20);
                $table->unsignedBigInteger('bytes');
                $table->string('blob_key', 255);
                $table->unsignedInteger('calendar_object_id')->nullable();
                $table->timestamp('created_at')->nullable();
                $table->unique(['document_id', 'epoch']);
                $table->index('created_at');
                $table->index('calendar_object_id');
                if ($withObjects) {
                    $table->foreign('calendar_object_id')->references('id')->on('calendarobjects')->onDelete('cascade');
                }
            });
        }

        if ($this->wgwHasTable('doc_yjs_state')) {
            if (! $this->wgwHasColumn('doc_yjs_state', 'epoch')) {
                $this->wgw()->table('doc_yjs_state', function (Blueprint $table): void {
                    $table->string('epoch', 20)->nullable();
                });
            }
            if (! $this->wgwHasColumn('doc_yjs_state', 'log_seq')) {
                $this->wgw()->table('doc_yjs_state', function (Blueprint $table): void {
                    $table->unsignedBigInteger('log_seq')->nullable();
                });
            }
        }
    }

    public function down(): void
    {
        $this->wgw()->dropIfExists('collab_epoch_archives');
        $this->wgw()->dropIfExists('collab_update_log');
        $this->wgw()->dropIfExists('collab_epochs');
        if ($this->wgwHasTable('doc_yjs_state') && $this->wgwHasColumn('doc_yjs_state', 'log_seq')) {
            $this->wgw()->table('doc_yjs_state', function (Blueprint $table): void {
                $table->dropColumn(['epoch', 'log_seq']);
            });
        }
    }
};
