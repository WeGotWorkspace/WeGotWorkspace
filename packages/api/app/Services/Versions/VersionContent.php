<?php

declare(strict_types=1);

namespace App\Services\Versions;

use App\Models\FileVersion;
use App\Models\JmapFileNode;
use App\Storage\WgwStorage;

/**
 * Rebuilds the full text of a version (spec § Storage, Integrity): the open
 * head is the Drive file itself; a sealed version is its keyframe, or the
 * nearest keyframe above it with the deltas below applied in turn. The result
 * is checked against the version's sha256; a mismatch is {@see VersionCorrupt}
 * and never wrong text.
 */
final class VersionContent
{
    public function __construct(
        private readonly WgwStorage $storage,
        private readonly VersionBlobs $blobs,
    ) {}

    /** @throws VersionCorrupt */
    public function of(FileVersion $version, ?JmapFileNode $node = null): string
    {
        if ($version->isOpen()) {
            return $this->openHeadContent($version, $node);
        }
        if ($version->seq === null) {
            throw new VersionCorrupt('A sealed version has no seq.');
        }
        $chain = FileVersion::query()
            ->where('document_id', $version->document_id)
            ->whereNotNull('seq')
            ->where('seq', '>=', $version->seq)
            ->orderBy('seq')
            ->get(['id', 'seq', 'kind', 'blob_key', 'content_sha256']);
        $deltas = [];
        $content = null;
        foreach ($chain as $link) {
            if ($link->kind === FileVersion::KIND_KEYFRAME) {
                $content = $this->blobs->readKeyframe((string) $link->blob_key);
                break;
            }
            $deltas[] = $link;
        }
        if ($content === null) {
            throw new VersionCorrupt('A delta chain has no keyframe above it.');
        }
        foreach (array_reverse($deltas) as $delta) {
            try {
                $content = EditScript::apply($content, $this->blobs->readDelta((string) $delta->blob_key));
            } catch (InvalidEditScript $e) {
                throw new VersionCorrupt($e->getMessage());
            }
        }

        return $this->verified($version, $content);
    }

    /** @throws VersionCorrupt */
    private function openHeadContent(FileVersion $head, ?JmapFileNode $node): string
    {
        $node ??= JmapFileNode::query()->where('node_id', $head->document_id)->whereNull('deleted_at')->first();
        $disk = $this->storage->files();
        if ($node === null || ! $disk->fileExists((string) $node->storage_key)) {
            throw new VersionCorrupt('The file of the open head is gone.');
        }
        $content = $disk->get((string) $node->storage_key);
        if (! is_string($content)) {
            throw new VersionCorrupt('The file of the open head cannot be read.');
        }

        return $this->verified($head, $content);
    }

    /** @throws VersionCorrupt */
    private function verified(FileVersion $version, string $content): string
    {
        if (! hash_equals($version->content_sha256, hash('sha256', $content))) {
            throw new VersionCorrupt('A rebuilt version does not match its hash.');
        }

        return $content;
    }
}
