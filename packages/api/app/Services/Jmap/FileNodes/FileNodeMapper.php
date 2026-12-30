<?php

declare(strict_types=1);

namespace App\Services\Jmap\FileNodes;

use App\Models\JmapFileNode;
use App\Services\Drive\ChatAttachmentPaths;
use App\Services\Drive\DriveGroupResolver;
use App\Services\Drive\DriveShareAuthorizer;
use App\Services\Drive\DriveShareIndicators;
use App\Services\Jmap\GetProjection;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapRequestContext;
use App\Services\Projects\ProjectFolderRegistry;
use App\Storage\StoragePaths;
use App\Storage\WgwStorage;

/**
 * JmapFileNode row → draft-ietf-jmap-filenode-14 FileNode object.
 *
 * myRights derives at read time from the existing path-scoped
 * DriveShareAuthorizer (design decision 5); content blobIds are node-derived
 * (`fnb-{nodeId}-{sha8}`) and stream from disk via /jmap/download (decision
 * 6). `modified`/`accessed` map to the disk mtime and `changed` to the index
 * row's update time — documented deviations (no per-client timestamps).
 */
final class FileNodeMapper
{
    public function __construct(
        private readonly WgwStorage $storage,
        private readonly DriveShareAuthorizer $authorizer,
        private readonly StoragePaths $paths,
        private readonly DriveGroupResolver $groups,
        private readonly FileNodeContentHasher $hasher,
        private readonly JmapRequestContext $context,
        private readonly ProjectFolderRegistry $projectFolders,
        private readonly DriveShareIndicators $shareIndicators,
        private readonly FileNodeStars $stars,
        private readonly FileNodeTags $tags = new FileNodeTags,
    ) {}

    /**
     * @param  list<JmapFileNode>  $nodes
     * @param  array{username: string, role: string}  $principal
     * @return list<array<string, mixed>>
     */
    public function toFileNodes(array $nodes, array $principal, ?GetProjection $projection = null): array
    {
        $projection ??= GetProjection::all();
        // External (guest) callers never see tags; internal share recipients do (#2402).
        $showTags = strtolower($principal['role']) !== 'guest';
        $tagMap = $showTags && $projection->wants('tags')
            ? $this->tags->forNodes(array_map(static fn (JmapFileNode $node): string => (string) $node->node_id, $nodes))
            : [];
        $shareFlags = $this->context->uses(JmapCapabilities::FILENODE_SHARE_FLAGS) && $projection->wants('shareFlags')
            ? $this->shareFlagsFor($nodes, $principal)
            : null;
        // WGW stars extension (#3222): the caller's own star; a guest has none.
        $starred = $this->stars->enabled() && $projection->wants(FileNodeStars::PROPERTY)
            ? (strtolower($principal['role']) === 'guest' ? [] : $this->stars->forNodes($principal['username'], $nodes))
            : null;

        return array_map(
            function (JmapFileNode $node) use ($principal, $projection, $tagMap, $shareFlags, $starred, $showTags): array {
                $shape = [
                    ...$this->toFileNode($node, $principal, $projection->wants('type')),
                    // WGW extension (#2402): who sees a node sees its tags.
                    ...($showTags ? ['tags' => $tagMap[(string) $node->node_id] ?? []] : []),
                ];
                if ($shareFlags !== null) {
                    $shape['shareFlags'] = $shareFlags[(string) $node->node_id] ?? null;
                }
                if ($starred !== null) {
                    $shape[FileNodeStars::PROPERTY] = $starred[(string) $node->node_id] ?? false;
                }

                return $projection->apply($shape);
            },
            $nodes,
        );
    }

    /**
     * WGW share-flags extension (#2063), only with its URN in `using`: the caller's own outgoing shares on each node, from
     * one batch lookup for the whole page, so a tree row can show its badge.
     * Every node of a member gets an object (all false without a share); a
     * guest gets null, as it owns nothing.
     *
     * @param  list<JmapFileNode>  $nodes
     * @param  array{username: string, role: string}  $principal
     * @return array<string, array{hasShares: bool, hasPublicShare: bool, hasTeamShare: bool}|null> node id → flags
     */
    private function shareFlagsFor(array $nodes, array $principal): array
    {
        if (strtolower($principal['role']) === 'guest' || $nodes === []) {
            return [];
        }

        $pathById = [];
        foreach ($nodes as $node) {
            $pathById[(string) $node->node_id] = $this->paths->normalizeVirtualPath('/'.$node->storage_key);
        }
        $indicators = $this->shareIndicators->forPaths($principal['username'], array_values(array_unique($pathById)));

        $flags = [];
        foreach ($pathById as $id => $path) {
            $public = $indicators[$path]['hasPublicShare'] ?? false;
            $team = $indicators[$path]['hasTeamShare'] ?? false;
            $flags[$id] = ['hasShares' => $public || $team, 'hasPublicShare' => $public, 'hasTeamShare' => $team];
        }

        return $flags;
    }

    /** The file's mtime; a node that vanished out of band falls back to the index timestamps. */
    public function modified(JmapFileNode $node): string
    {
        try {
            return gmdate('Y-m-d\TH:i:s\Z', (int) $this->storage->files()->lastModified((string) $node->storage_key));
        } catch (\Throwable) {
            return $node->updated_at?->toIso8601ZuluString() ?? gmdate('Y-m-d\TH:i:s\Z');
        }
    }

    /**
     * `$withType` false skips the on-disk MIME sniff (the dominant cost of a list read);
     * `type` is then null, so only a caller that drops `type` may pass it.
     *
     * @param  array{username: string, role: string}  $principal
     * @return array<string, mixed>
     */
    public function toFileNode(JmapFileNode $node, array $principal, bool $withType = true): array
    {
        $key = (string) $node->storage_key;
        $isDir = (bool) $node->is_dir;
        $modified = $this->modified($node);
        $rights = $this->rightsFor($key, $principal);

        $shape = [
            'id' => (string) $node->node_id,
            'parentId' => $node->parent_node_id !== null ? (string) $node->parent_node_id : null,
            'nodeType' => $isDir ? 'directory' : 'file',
            'blobId' => $isDir ? null : $this->blobId($node),
            'target' => null,
            'size' => $isDir ? null : (int) ($node->size_bytes ?? 0),
            'name' => (string) $node->name,
            'type' => $isDir || ! $withType ? null : $this->mediaType($key),
            'created' => $node->created_at?->toIso8601ZuluString() ?? $modified,
            'modified' => $modified,
            'accessed' => $modified,
            'changed' => $node->updated_at?->toIso8601ZuluString() ?? $modified,
            'executable' => false,
            'isSubscribed' => true,
            'myRights' => $rights,
            'shareWith' => null,
            'role' => null,
        ];
        if (! $isDir && $this->context->uses(JmapCapabilities::FILENODE_VERSION_CHECK)) {
            // WGW version-check extension: the client does not offer
            // *Replace* for a file whose true hash is still pending.
            $shape['contentHashPending'] = (bool) $node->hash_pending;
        }
        if ($this->context->uses(JmapCapabilities::FILENODE_TREE)) {
            // WGW tree extension (#2063): the virtual path, the inverse of
            // StoragePaths::virtualToStorageKey. A share root keeps its owner's path,
            // so two share roots with the same name stay apart.
            $shape['path'] = '/'.$key;
        }

        return $shape;
    }

    /**
     * Node-derived content blobId: fnb-{nodeId}-{8 hex}. The 8 hex are the
     * start of the true sha256, so the id changes with the content
     * (draft-14 allows a mutable blobId). While the node's hash is pending
     * they are a provisional version from size and mtime instead; the id
     * changes once more when the true hash lands.
     */
    public function blobId(JmapFileNode $node): string
    {
        $sha = $this->ensureContentSha($node);
        if ($sha !== null) {
            return 'fnb-'.$node->node_id.'-'.substr($sha, 0, 8);
        }

        return 'fnb-'.$node->node_id.'-'.($this->hasher->provisional((string) $node->storage_key) ?? '00000000');
    }

    /**
     * Whether $blobId is the node's current blobId: the same strict
     * comparison for a content hash and for a provisional version, so a
     * provisional id minted before an out-of-band overwrite is a miss.
     */
    public function isCurrentBlobId(JmapFileNode $node, string $blobId): bool
    {
        if ((bool) $node->is_dir) {
            return false;
        }
        if ((bool) $node->hash_pending && $this->hasher->provisional((string) $node->storage_key) === null) {
            return false;
        }

        return hash_equals($this->blobId($node), $blobId);
    }

    /**
     * The node's true sha256, or null while it is hash-pending. Legacy rows
     * without a hash go through the same bounded hashing as discovered
     * files: hashed now when small, otherwise marked hash-pending — a large
     * file is never hashed whole inside a request.
     */
    public function ensureContentSha(JmapFileNode $node): ?string
    {
        if ((bool) $node->hash_pending || (bool) $node->is_dir) {
            return null;
        }
        $existing = $node->content_sha256;
        if (is_string($existing) && $existing !== '') {
            return $existing;
        }

        $sha = $this->hasher->discover((string) $node->storage_key);
        if ($sha === null) {
            if ($this->hasher->basis((string) $node->storage_key) === null) {
                // Missing content: the download resolver 404s.
                return hash('sha256', '');
            }
            $this->hasher->markPending($node);
            $this->persistIfStillUnhashed($node, ['hash_pending' => true]);

            return null;
        }
        // Persist without bumping change_seq: this id was never exposed in
        // another form, so nothing about the node changed. Conditional: a
        // write that landed meanwhile has stored its own hash, which wins.
        if (! $this->persistIfStillUnhashed($node, ['content_sha256' => $sha])) {
            $current = JmapFileNode::query()->where('node_id', $node->node_id)->value('content_sha256');

            return is_string($current) && $current !== '' ? $current : null;
        }
        $node->content_sha256 = $sha;

        return $sha;
    }

    /**
     * @param  array<string, mixed>  $values
     */
    private function persistIfStillUnhashed(JmapFileNode $node, array $values): bool
    {
        return JmapFileNode::query()
            ->where('node_id', $node->node_id)
            ->whereNull('content_sha256')
            ->update($values) === 1;
    }

    /**
     * Draft-14 FilesRights from the drive's path-scoped access model.
     *
     * @param  array{username: string, role: string}  $principal
     * @return array<string, bool>
     */
    public function rightsFor(string $key, array $principal): array
    {
        $virtual = '/'.ltrim($key, '/');
        try {
            $context = $this->authorizer->resolvePathContext($virtual, $principal);
            $rights = $context['rights'];
            $isGrantRoot = $context['scopeRoot'] !== null
                && $context['scopeRoot'] === $this->paths->normalizeVirtualPath($virtual);
        } catch (\Throwable) {
            $rights = [];
            $isGrantRoot = false;
        }

        $mayView = (bool) ($rights['mayView'] ?? false);
        $mayEdit = (bool) ($rights['mayEditContent'] ?? false);
        $mayStructure = (bool) ($rights['mayManageStructure'] ?? false);
        $mayShare = (bool) ($rights['mayShare'] ?? false);
        // REST note-path rights stay view|edit (no structure) for shares.
        // FileNode/set still needs owner/member structure on their `.notes` tree.
        $username = (string) $principal['username'];
        if (
            $this->paths->isNotePath($virtual)
            && $username !== ''
            && $this->paths->isPathAllowed($virtual, $username, $this->groups->allowedGroupSlugs($username), false)
        ) {
            $mayStructure = $mayView;
        }

        // A guest on an `edit` link may add files (#1715); the guest write
        // rules refuse folders, renames, moves, and deletes whatever this says.
        $mayAddChildren = $mayStructure
            || (strtolower($principal['role']) === 'guest' && $mayEdit);

        // A Drive root goes with its user or Team, and FileNode/set refuses it (#819). A
        // Project folder follows its Project (#817). Neither is renamed, moved or deleted on its own.
        $sealed = $isGrantRoot
            || preg_match('#^(users|groups)/[^/]+$#', trim($key, '/')) === 1
            || ($mayStructure && $this->projectFolders->isProjectFolderKey($key));

        // Chat image folders are server-written and follow their messages (#2495).
        if (ChatAttachmentPaths::parseStorageKey($key) !== null) {
            $mayAddChildren = $mayStructure = $mayEdit = $mayShare = false;
        }

        return [
            'mayRead' => $mayView,
            'mayAddChildren' => $mayAddChildren,
            'mayRename' => $mayStructure && ! $sealed,
            'mayDelete' => $mayStructure && ! $sealed,
            'mayModifyContent' => $mayEdit,
            // shareWith writes stay off the envelope; mayShare still
            // reflects DriveShareAuthorizer so the REST share dialog shows.
            'mayShare' => $mayShare,
        ];
    }

    private function mediaType(string $key): string
    {
        try {
            $type = $this->storage->files()->mimeType($key);
        } catch (\Throwable) {
            $type = false;
        }

        return is_string($type) && $type !== '' ? $type : 'application/octet-stream';
    }
}
