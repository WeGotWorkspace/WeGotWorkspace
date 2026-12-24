<?php

declare(strict_types=1);

namespace App\Services\Versions;

use App\Exceptions\ApiHttpException;
use App\Models\FileVersion;
use App\Models\JmapFileNode;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;

/**
 * The version headers of a collab PUT (Epic #2399, spec § API):
 *
 * - `X-Wgw-Restored-From`: a restore made in the browser. The head is sealed
 *   as `before_restore` first, and the save is sealed at once as
 *   `restored_from`.
 * - `X-Wgw-Merges-Checkpoint`: the first save after a checkpoint upload. The
 *   head is sealed first, and the save is sealed at once with the merge
 *   link; a save byte-identical to that sealed head puts the link there.
 * - `X-Wgw-Editors`: whose edits the save carries, kept only for principals
 *   with edit access (`editedBy`, a display hint).
 *
 * A version of another document in either id header is 422
 * `version_not_in_file`, before anything is written. After the write,
 * nothing here fails the save: a failure is logged.
 */
final class CollabVersionSave
{
    /** No version headers (a save without text). */
    public const NONE = ['restoredFrom' => null, 'mergesCheckpoint' => null, 'editors' => []];

    private const MAX_EDITORS = 50;

    public function __construct(
        private readonly FileNodeIndexService $fileNodes,
        private readonly VersionStore $store,
        private readonly VersionRecorder $recorder,
        private readonly VersionLocks $locks,
        private readonly VersionAccess $access,
    ) {}

    /**
     * Reads and checks the headers. Runs before any byte is written.
     *
     * @return array{restoredFrom: string|null, mergesCheckpoint: string|null, editors: list<string>}
     */
    public function options(Request $request, string $documentKey): array
    {
        $restoredFrom = self::versionHeader($request, VersionHeaders::RESTORED_FROM);
        $mergesCheckpoint = self::versionHeader($request, VersionHeaders::MERGES_CHECKPOINT);
        if ($restoredFrom !== null || $mergesCheckpoint !== null) {
            $node = $this->fileNodes->liveByKey($documentKey);
            foreach ([$restoredFrom, $mergesCheckpoint] as $versionId) {
                if ($versionId === null) {
                    continue;
                }
                $version = $this->store->byVersionId($versionId);
                if ($node === null || $version === null || $version->document_id !== (string) $node->node_id) {
                    throw new ApiHttpException(422, 'That version does not belong to this file.', 'version_not_in_file');
                }
            }
        }

        return [
            'restoredFrom' => $restoredFrom,
            'mergesCheckpoint' => $mergesCheckpoint,
            'editors' => self::editorIds($request),
        ];
    }

    /**
     * The pre-write hook of the save.
     *
     * @param  array{restoredFrom: string|null, mergesCheckpoint: string|null, editors: list<string>}  $options
     */
    public function before(string $documentKey, ?WriteActor $actor, array $options): void
    {
        if ($options['restoredFrom'] !== null) {
            $this->fileNodes->recordBeforeVersionedWrite($documentKey, $actor, WriteKind::Collab, FileVersion::LABEL_BEFORE_RESTORE);

            return;
        }
        if ($options['mergesCheckpoint'] !== null && VersionRecorder::recording()) {
            $node = $this->fileNodes->liveByKey($documentKey);
            if ($node !== null) {
                // The merge version never holds someone else's still-open edits.
                $this->guarded($node, fn (): ?FileVersion => $this->recorder->sealCurrent($node));

                return;
            }
        }
        $this->fileNodes->recordBeforeVersionedWrite($documentKey, $actor, WriteKind::Collab);
    }

    /**
     * After the write was recorded: seals a restore or merge save at once,
     * and stores the editors.
     *
     * @param  array{restoredFrom: string|null, mergesCheckpoint: string|null, editors: list<string>}  $options
     */
    public function after(JmapFileNode $node, string $sha256, array $options): void
    {
        if (! VersionRecorder::recording()) {
            return;
        }
        $this->guarded($node, fn (): mixed => $this->locks->with([(string) $node->node_id], function () use ($node, $sha256, $options): bool {
            $documentId = (string) $node->node_id;
            $head = $this->store->openHead($documentId);
            $version = $head !== null && $head->content_sha256 === $sha256 ? $head : $this->store->newestSealed($documentId);
            if ($version === null || $version->content_sha256 !== $sha256) {
                return false;
            }
            $editors = array_values(array_filter($options['editors'], fn (string $id): bool => $this->access->mayEdit($node, $id)));
            if ($editors !== []) {
                $version->edited_by = array_values(array_unique([...($version->edited_by ?? []), ...$editors]));
                $version->save();
            }
            $sealNow = $options['restoredFrom'] !== null || $options['mergesCheckpoint'] !== null;
            if ($sealNow && $version->isOpen()) {
                $label = $options['restoredFrom'] !== null ? FileVersion::LABEL_RESTORED_FROM : null;
                $version = $this->recorder->sealCurrent($node, $label) ?? $version;
            }
            if ($options['restoredFrom'] !== null && $version->label === FileVersion::LABEL_RESTORED_FROM) {
                $version->restored_from_version_id = $options['restoredFrom'];
                $version->save();
            }
            if ($options['mergesCheckpoint'] !== null) {
                $this->linkMerge($version, $options['mergesCheckpoint']);
            }

            return true;
        }));
    }

    private function linkMerge(FileVersion $version, string $tipVersionId): void
    {
        if ($version->version_id === $tipVersionId || ($version->merge_parent_version_id !== null && $version->merge_parent_version_id !== $tipVersionId)) {
            Log::warning('file_version_merge_link_skipped', ['document_id' => $version->document_id, 'merged_into' => $version->version_id, 'tip' => $tipVersionId]);

            return;
        }
        $version->merge_parent_version_id = $tipVersionId;
        $version->save();
        FileVersion::query()->where('version_id', $tipVersionId)->update(['pending_merge' => false]);
    }

    private static function versionHeader(Request $request, string $name): ?string
    {
        $value = $request->headers->get($name);
        if ($value === null || trim($value) === '') {
            return null;
        }
        $value = trim($value);
        if (preg_match(CheckpointBatch::ULID, $value) !== 1) {
            throw new ApiHttpException(400, $name.' is not a version id.', 'bad_request');
        }

        return $value;
    }

    /** @return list<string> */
    private static function editorIds(Request $request): array
    {
        $value = (string) $request->headers->get(VersionHeaders::EDITORS, '');
        $ids = [];
        foreach (explode(',', $value) as $id) {
            $id = strtolower(trim($id));
            if ($id !== '' && strlen($id) <= 128 && ! in_array($id, $ids, true)) {
                $ids[] = $id;
            }
            if (count($ids) >= self::MAX_EDITORS) {
                break;
            }
        }

        return $ids;
    }

    /** @param  callable(): mixed  $fn */
    private function guarded(JmapFileNode $node, callable $fn): void
    {
        try {
            $fn();
        } catch (\Throwable $e) {
            Log::error('file_version_record_failed', ['node_id' => (string) $node->node_id, 'error' => $e->getMessage()]);
        }
    }
}
