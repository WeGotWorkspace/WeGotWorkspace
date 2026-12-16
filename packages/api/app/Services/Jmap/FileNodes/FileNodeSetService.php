<?php

declare(strict_types=1);

namespace App\Services\Jmap\FileNodes;

use App\Events\EventDispatch;
use App\Models\JmapFileNode;
use App\Services\Drive\ChatAttachmentPaths;
use App\Services\Drive\DocAttachmentPaths;
use App\Services\Drive\DriveShareAuthorizer;
use App\Services\Drive\DriveStarService;
use App\Services\Jmap\Blobs\JmapBlobService;
use App\Services\Jmap\Blobs\StorageFullException;
use App\Services\Versions\WriteActor;
use App\Services\Versions\WriteKind;
use App\Storage\WgwStorage;

/**
 * FileNode/set semantics (draft-ietf-jmap-filenode-14 §3.2.3, #450):
 * create/update/destroy against the disk + node index, with sibling
 * uniqueness, onExists (null/replace/rename/newest), onDestroyRemoveChildren
 * + nodeHasChildren, cycle protection on moves, and rights checks via the
 * drive's path-scoped access model.
 *
 * File content follows the consume pattern (design decision 6): a
 * create/update references an uploaded `jb-` blob whose bytes are attached
 * to the file by streaming — a move for the last reference, a streamed copy
 * otherwise (FileNodeBlobAttacher, #1500); afterwards the node's blobId is
 * the node-derived `fnb-` id.
 *
 * Version check (#1500, https://wegotworkspace.org/jmap/filenode-version-check):
 * an update may carry `expectedBlobId`, accepted only when that capability
 * is in `using`. If the node no longer has that blobId — or its hash is
 * still pending — the update fails with `versionMismatch` and nothing is
 * overwritten. *Replace* is such an update, never a create with
 * onExists "replace" (that destroys the node and its shares).
 *
 * Note files (`.md` under `.notes`) accept a `note` {title, tags} patch.
 * Frontmatter does not parse or emit YAML `starred` — starring is Drive stars.
 *
 * Unified search follows FileNodeIndexService writes. This service still
 * fires the drive mutation notify after create and content update.
 */
final class FileNodeSetService
{
    // `modified` on a create decides onExists=newest (draft-14); it is stored
    // only with the client-modified capability ({@see FileNodeClientModified}).
    private const SUPPORTED_CREATE_PROPS = ['parentId', 'name', 'nodeType', 'blobId', 'size', 'type', 'modified'];

    private const SUPPORTED_UPDATE_PROPS = ['parentId', 'name', 'blobId', 'size', 'tagsAdd', 'tagsRemove'];

    /** @var array<string, int> blobId → references left in this request */
    private array $blobReferences = [];

    /** @var array<string, array<string, mixed>> */
    private array $created = [];

    /** @var array<string, array<string, mixed>|null> */
    private array $updated = [];

    /** @var list<string> */
    private array $destroyed = [];

    /** @var array<string, array<string, mixed>> */
    private array $notCreated = [];

    /** @var array<string, array<string, mixed>> */
    private array $notUpdated = [];

    /** @var array<string, array<string, mixed>> */
    private array $notDestroyed = [];

    public function __construct(
        private readonly FileNodeIndexService $index,
        private readonly FileNodeMapper $mapper,
        private readonly FileNodeAccountSupport $accounts,
        private readonly JmapBlobService $blobs,
        private readonly WgwStorage $storage,
        private readonly FileNodeNoteContent $notes,
        private readonly DriveStarService $stars,
        private readonly DriveShareAuthorizer $authorizer,
        private readonly FileNodeRelocator $relocator,
        private readonly FileNodeRootMarkers $markers,
        private readonly FileNodeBlobAttacher $attacher,
        private readonly FileNodeVersionCheck $versionCheck,
        private readonly FileNodeClientModified $clientModified,
        private readonly EventDispatch $eventDispatch = new EventDispatch([]),
        private readonly FileNodeTags $tags = new FileNodeTags,
    ) {}

    /**
     * @param  array<string, mixed>  $create
     * @param  array<string, mixed>  $update
     * @param  list<mixed>  $destroy
     * @param  array<string, string>  $destroyVersions  node id => expected blobId
     * @return array<string, mixed>
     */
    public function apply(
        string $username,
        array $create,
        array $update,
        array $destroy,
        ?string $onExists,
        bool $onDestroyRemoveChildren,
        bool $compareCaseInsensitively,
        array $destroyVersions = [],
    ): array {
        $this->created = $this->updated = $this->notCreated = $this->notUpdated = $this->notDestroyed = [];
        $this->destroyed = [];
        $this->blobReferences = $this->countBlobReferences([...array_values($create), ...array_values($update)]);

        // One marker batch for the whole call: a batch move or upload bumps
        // each Drive root once ({@see FileNodeRootMarkers}).
        $this->markers->batch(function () use ($username, $create, $update, $destroy, $onExists, $onDestroyRemoveChildren, $compareCaseInsensitively, $destroyVersions): void {
            $principal = $this->accounts->principalFor($username);
            $roots = $this->accounts->ensureAccountIndexed($username);

            // Destroys first, deepest-first, so replace/create can reuse names
            // and "all children destroyed in the same operation" holds (§3.2.3).
            $this->applyDestroys($destroy, $principal, $roots, $onDestroyRemoveChildren, $destroyVersions);

            foreach ($create as $creationId => $payload) {
                $creationId = (string) $creationId;
                if (! is_array($payload)) {
                    $this->notCreated[$creationId] = $this->invalidProperties('FileNode create entry must be an object.');

                    continue;
                }
                try {
                    $this->created[$creationId] = $this->applyCreate($username, $payload, $principal, $roots, $onExists, $onDestroyRemoveChildren, $compareCaseInsensitively);
                } catch (FileNodeSetError $e) {
                    $this->notCreated[$creationId] = $e->shape;
                }
            }

            foreach ($update as $nodeId => $patch) {
                $nodeId = (string) $nodeId;
                if (! is_array($patch)) {
                    $this->notUpdated[$nodeId] = $this->invalidProperties('FileNode update entry must be an object.');

                    continue;
                }
                try {
                    $this->updated[$nodeId] = $this->applyUpdate($username, $nodeId, $patch, $principal, $roots, $onExists, $onDestroyRemoveChildren, $compareCaseInsensitively);
                } catch (FileNodeSetError $e) {
                    $this->notUpdated[$nodeId] = $e->shape;
                }
            }
        });

        return [
            'created' => $this->created,
            'updated' => $this->updated,
            'destroyed' => $this->destroyed,
            'notCreated' => $this->notCreated,
            'notUpdated' => $this->notUpdated,
            'notDestroyed' => $this->notDestroyed,
        ];
    }

    /**
     * @param  list<mixed>  $destroy
     * @param  array{username: string, role: string}  $principal
     * @param  list<string>  $roots
     * @param  array<string, string>  $versions
     */
    private function applyDestroys(array $destroy, array $principal, array $roots, bool $onDestroyRemoveChildren, array $versions): void
    {
        $targets = [];
        foreach ($destroy as $nodeId) {
            if (! is_string($nodeId) || $nodeId === '') {
                continue;
            }
            $node = $this->accounts->visibleLiveNode($nodeId, $roots);
            if ($node === null) {
                $this->notDestroyed[$nodeId] = ['type' => 'notFound', 'description' => 'FileNode not found.'];

                continue;
            }
            $targets[$nodeId] = $node;
        }

        // Deepest-first so destroying a directory plus its children in one
        // call never trips nodeHasChildren.
        uasort($targets, static fn (JmapFileNode $a, JmapFileNode $b): int => substr_count((string) $b->storage_key, '/') <=> substr_count((string) $a->storage_key, '/'));

        $keptFolders = [];
        foreach ($targets as $nodeId => $node) {
            $key = (string) $node->storage_key;
            try {
                // A file that changed is kept, also when its folder is in the same call.
                if (isset($keptFolders[$key])) {
                    throw new FileNodeSetError(['type' => 'nodeHasChildren', 'description' => 'A file in this directory changed and was kept.']);
                }
                $this->destroyNode($node, $principal, $onDestroyRemoveChildren, $versions[$nodeId] ?? null);
                $this->destroyed[] = $nodeId;
            } catch (FileNodeSetError $e) {
                $this->notDestroyed[$nodeId] = $e->shape;
                if ($e->shape['type'] === 'versionMismatch') {
                    for ($folder = dirname($key); $folder !== '.'; $folder = dirname($folder)) {
                        $keptFolders[$folder] = true;
                    }
                }
            }
        }
    }

    /**
     * @param  array{username: string, role: string}  $principal
     */
    private function destroyNode(JmapFileNode $node, array $principal, bool $onDestroyRemoveChildren, ?string $expectedBlobId = null): void
    {
        $key = (string) $node->storage_key;
        $this->guardDestroy($node, $principal, $onDestroyRemoveChildren);
        $claimed = $expectedBlobId !== null;
        $claimedSeq = null;
        if ($claimed) {
            $this->versionCheck->guard($node, $expectedBlobId);
            $claimedSeq = $this->versionCheck->claimForDestroy($node);
        }
        // A lost claim is not ours to roll back: release() would clear a pending state someone else owns.
        $lost = false;
        $assertHeld = function () use ($node, $claimedSeq, &$lost): void {
            if ($claimedSeq === null) {
                return;
            }
            try {
                $this->versionCheck->assertClaimHeld($node, $claimedSeq);
            } catch (FileNodeSetError $e) {
                $lost = true;
                throw $e;
            }
        };

        try {
            if ($this->relocator->trashIfGrantee($node, $principal, $assertHeld)) {
                if ($claimed) {
                    $this->versionCheck->release($node);
                }

                return;
            }
            $assertHeld();
            $disk = $this->storage->files();
            if ($node->is_dir) {
                $disk->deleteDirectory($key);
            } elseif ($disk->fileExists($key)) {
                $disk->delete($key);
            }
        } catch (\Throwable $e) {
            if ($claimed && ! $lost) {
                $this->versionCheck->release($node);
            }
            throw $e;
        }
        $this->relocator->afterHardDelete($key);
        if ($claimed) {
            $this->versionCheck->clearTombstonePending($node);
        }
    }

    /**
     * @param  array{username: string, role: string}  $principal
     */
    private function guardDestroy(JmapFileNode $node, array $principal, bool $onDestroyRemoveChildren): void
    {
        if ($node->parent_node_id === null) {
            throw new FileNodeSetError(['type' => 'forbidden', 'description' => 'Root nodes cannot be destroyed.']);
        }
        if (! $this->mapper->rightsFor((string) $node->storage_key, $principal)['mayDelete']) {
            throw new FileNodeSetError(['type' => 'forbidden', 'description' => 'No permission to destroy this node.']);
        }
        if ($node->is_dir && ! $onDestroyRemoveChildren && $this->index->hasLiveChildren((string) $node->node_id)) {
            throw new FileNodeSetError(['type' => 'nodeHasChildren', 'description' => 'The directory has children; pass onDestroyRemoveChildren to remove them.']);
        }
    }

    /**
     * @param  array<string, mixed>  $payload
     * @param  array{username: string, role: string}  $principal
     * @param  list<string>  $roots
     * @return array<string, mixed>
     */
    private function applyCreate(
        string $username,
        array $payload,
        array $principal,
        array $roots,
        ?string $onExists,
        bool $onDestroyRemoveChildren,
        bool $compareCaseInsensitively,
    ): array {
        $unsupported = array_diff(array_keys($payload), self::SUPPORTED_CREATE_PROPS);
        if ($unsupported !== []) {
            throw new FileNodeSetError($this->invalidProperties(
                'Unsupported properties: '.implode(', ', array_map(strval(...), $unsupported)).'.',
                array_values(array_map(strval(...), $unsupported)),
            ));
        }

        if (array_key_exists('target', $payload) || ($payload['nodeType'] ?? null) === 'symlink') {
            throw new FileNodeSetError($this->invalidProperties('Symlink nodes are not supported.', ['nodeType']));
        }

        $parentId = $payload['parentId'] ?? null;
        if (! is_string($parentId) || $parentId === '') {
            // mayCreateTopLevelFileNode is false: roots are fixed.
            throw new FileNodeSetError($this->invalidProperties('parentId is required.', ['parentId']));
        }
        $parent = $this->accounts->visibleLiveNode($parentId, $roots);
        if ($parent === null || ! $parent->is_dir) {
            throw new FileNodeSetError($this->invalidProperties('parentId must reference an existing directory.', ['parentId']));
        }
        if (! $this->mapper->rightsFor((string) $parent->storage_key, $principal)['mayAddChildren']) {
            throw new FileNodeSetError(['type' => 'forbidden', 'description' => 'No permission to create children here.']);
        }

        $name = FileNodeNames::valid($payload['name'] ?? null);
        $this->assertNotChatAttachmentKey($parent->storage_key.'/'.$name);
        $note = $this->notes->patch($payload);
        $modified = $this->clientModified->requested($payload);
        $blobId = $payload['blobId'] ?? null;
        $hasBlob = is_string($blobId) && $blobId !== '';
        $nodeType = $payload['nodeType'] ?? ($hasBlob || $note !== null ? 'file' : 'directory');
        if ($nodeType !== 'file' && $nodeType !== 'directory') {
            throw new FileNodeSetError($this->invalidProperties('nodeType must be "file" or "directory".', ['nodeType']));
        }
        if ($nodeType === 'directory' && $note !== null) {
            throw new FileNodeSetError($this->invalidProperties('Directory nodes must not carry a note projection.', ['note']));
        }
        if ($nodeType === 'file' && ! $hasBlob && $note === null) {
            throw new FileNodeSetError($this->invalidProperties('File nodes require a blobId.', ['blobId']));
        }
        if ($nodeType === 'directory' && $blobId !== null) {
            throw new FileNodeSetError($this->invalidProperties('Directory nodes must not carry a blobId.', ['blobId']));
        }

        $pending = null;
        $name = $this->resolveCollision($parent, $name, $onExists, $onDestroyRemoveChildren, $compareCaseInsensitively, $principal, $payload, incomingIsFile: $nodeType === 'file', pending: $pending);
        $key = $parent->storage_key.'/'.$name;
        $disk = $this->storage->files();
        $replaced = $this->clientModified->versionOnDisk($key, $modified);

        if ($nodeType === 'directory') {
            if ($pending !== null) {
                $pending();
            }
            $disk->makeDirectory($key);
            $this->clientModified->stamp($key, $modified);
            $node = $this->index->recordCreate($key, null, WriteActor::fromPrincipal($principal), WriteKind::Create);
        } else {
            $sha256 = $this->writeContent($username, $key, $name, $note, $hasBlob ? (string) $blobId : null, $payload['size'] ?? null, $pending);
            $this->clientModified->stamp($key, $modified, $replaced);
            $node = $this->index->recordContentWrite($key, $sha256, WriteActor::fromPrincipal($principal), WriteKind::Create);
        }

        if ($node === null) {
            throw new FileNodeSetError(['type' => 'serverFail', 'description' => 'Could not index the created node.']);
        }

        $node = $this->finalizeAttachmentFileName($node, $parent);

        $this->eventDispatch->fireMutation('system', 'drive', 'written', 'files/'.(string) $node->storage_key);

        return $this->mapper->toFileNode($node, $principal);
    }

    /**
     * @param  array<string, mixed>  $patch
     * @param  array{username: string, role: string}  $principal
     * @param  list<string>  $roots
     * @return array<string, mixed>|null
     */
    private function applyUpdate(
        string $username,
        string $nodeId,
        array $patch,
        array $principal,
        array $roots,
        ?string $onExists,
        bool $onDestroyRemoveChildren,
        bool $compareCaseInsensitively,
    ): ?array {
        $node = $this->accounts->visibleLiveNode($nodeId, $roots);
        if ($node === null) {
            throw new FileNodeSetError(['type' => 'notFound', 'description' => 'FileNode not found.']);
        }

        $unsupported = array_diff(array_keys($patch), $this->clientModified->supportedUpdateProps($this->versionCheck->supportedUpdateProps(self::SUPPORTED_UPDATE_PROPS)));
        if ($unsupported !== []) {
            throw new FileNodeSetError($this->invalidProperties(
                'Unsupported update properties: '.implode(', ', array_map(strval(...), $unsupported)).'.',
                array_values(array_map(strval(...), $unsupported)),
            ));
        }
        $guarded = null;
        if (array_key_exists('expectedBlobId', $patch)) {
            $this->versionCheck->guard($node, $patch['expectedBlobId']);
            $guarded = $node;
        }

        $serverSet = [];
        $note = $this->notes->patch($patch);
        $modified = $this->clientModified->requested($patch);
        if ($modified !== null && ! $this->mapper->rightsFor((string) $node->storage_key, $principal)['mayModifyContent']) {
            throw new FileNodeSetError(['type' => 'forbidden', 'description' => 'No permission to change the modification time.']);
        }
        $tagDelta = $this->tags->patch($patch);
        if ($tagDelta !== null && ! $this->mayChangeTags((string) $node->storage_key, $principal)) {
            throw new FileNodeSetError(['type' => 'forbidden', 'description' => 'No permission to change the tags of this node.']);
        }
        if ($tagDelta !== null) {
            // Before any move, rename or content write: a refused tag change
            // must leave the node untouched.
            $this->tags->assertFits((string) $node->node_id, $tagDelta['add'], $tagDelta['remove']);
        }
        // Destroying a replaced sibling and renaming run together, just
        // before the content changes: an attach that is refused leaves both
        // undone.
        $pending = null;
        $relocate = null;
        $targetKey = (string) $node->storage_key;
        $targetName = (string) $node->name;

        $wantsMove = array_key_exists('name', $patch) || array_key_exists('parentId', $patch);
        if ($wantsMove) {
            if ($node->parent_node_id === null) {
                throw new FileNodeSetError(['type' => 'forbidden', 'description' => 'Root nodes cannot be renamed or moved.']);
            }
            if (! $this->mapper->rightsFor((string) $node->storage_key, $principal)['mayRename']) {
                throw new FileNodeSetError(['type' => 'forbidden', 'description' => 'No permission to rename or move this node.']);
            }

            $newParent = $this->accounts->visibleLiveNode($node->parent_node_id, $roots);
            if (array_key_exists('parentId', $patch)) {
                $parentId = $patch['parentId'];
                if (! is_string($parentId) || $parentId === '') {
                    throw new FileNodeSetError($this->invalidProperties('parentId must reference a directory.', ['parentId']));
                }
                $newParent = $this->accounts->visibleLiveNode($parentId, $roots);
            }
            if ($newParent === null || ! $newParent->is_dir) {
                throw new FileNodeSetError($this->invalidProperties('parentId must reference an existing directory.', ['parentId']));
            }
            if (! $this->mapper->rightsFor((string) $newParent->storage_key, $principal)['mayAddChildren']) {
                throw new FileNodeSetError(['type' => 'forbidden', 'description' => 'No permission to move into the target directory.']);
            }
            // Cycle protection (§3.2.3): the destination must not be the
            // node itself or one of its descendants.
            if ($newParent->node_id === $node->node_id
                || str_starts_with($newParent->storage_key.'/', $node->storage_key.'/')) {
                throw new FileNodeSetError($this->invalidProperties('Cannot move a node into itself.', ['parentId']));
            }

            try {
                $fromScope = $this->authorizer->scopeRootFor('/'.$node->storage_key, $principal);
                $toScope = $this->authorizer->scopeRootFor('/'.$newParent->storage_key, $principal);
            } catch (\InvalidArgumentException) {
                throw new FileNodeSetError(['type' => 'forbidden', 'description' => 'No permission to move this node.']);
            }
            if ($fromScope !== $toScope) {
                throw new FileNodeSetError(['type' => 'forbidden', 'description' => 'Nodes cannot be moved across a share boundary.']);
            }

            $newName = array_key_exists('name', $patch)
                ? FileNodeNames::valid($patch['name'])
                : (string) $node->name;
            $newName = $this->resolveCollision($newParent, $newName, $onExists, $onDestroyRemoveChildren, $compareCaseInsensitively, $principal, $patch, (string) $node->node_id, pending: $pending);

            $fromKey = (string) $node->storage_key;
            $toKey = $newParent->storage_key.'/'.$newName;
            $this->assertNotChatAttachmentKey($toKey);
            if ($toKey !== $fromKey) {
                $relocate = function () use (&$node, $toKey): void {
                    $node = $this->relocator->move($node, $toKey);
                };
            }
            $targetKey = $toKey;
            $targetName = $newName;
        }

        $wantsContent = array_key_exists('blobId', $patch) || $note !== null;
        $claimed = false;
        $before = function () use ($guarded, $wantsContent, &$pending, &$relocate, &$claimed): void {
            // Claim first: a concurrent writer with the same expectedBlobId
            // loses here, before it destroys or renames anything.
            if ($guarded !== null && $wantsContent) {
                $this->versionCheck->claim($guarded);
                $claimed = true;
            }
            if ($pending !== null) {
                $pending();
            }
            if ($relocate !== null) {
                $relocate();
            }
        };
        if (! $wantsContent) {
            $before();
        }
        if ($wantsContent) {
            $replaced = $this->clientModified->versionOnDisk((string) $node->storage_key, $modified);
            $replacedSha = $node->content_sha256;
            if ($node->is_dir) {
                throw new FileNodeSetError($this->invalidProperties(
                    'Directory nodes have no content.',
                    array_key_exists('blobId', $patch) ? ['blobId'] : ['note'],
                ));
            }
            if (! $this->mapper->rightsFor((string) $node->storage_key, $principal)['mayModifyContent']) {
                throw new FileNodeSetError(['type' => 'forbidden', 'description' => 'No permission to modify content.']);
            }
            $blobId = null;
            if (array_key_exists('blobId', $patch)) {
                $blobId = $patch['blobId'];
                if (! is_string($blobId) || $blobId === '') {
                    throw new FileNodeSetError($this->invalidProperties('blobId must be a non-empty id.', ['blobId']));
                }
            }
            try {
                $sha256 = $this->writeContent($username, $targetKey, $targetName, $note, $blobId, $patch['size'] ?? null, $before);
            } catch (\Throwable $e) {
                // A claimed write that failed leaves the node hash-pending:
                // roll it back so a retry with the same expectedBlobId works.
                if ($claimed && $guarded !== null) {
                    $this->versionCheck->release($guarded);
                }
                throw $e;
            }
            $this->clientModified->stamp($targetKey, $modified, $replacedSha === $sha256 ? null : $replaced);
            $node = $this->index->recordContentWrite($targetKey, $sha256, WriteActor::fromPrincipal($principal), WriteKind::Outside) ?? $node;
            $this->eventDispatch->fireMutation('system', 'drive', 'written', 'files/'.(string) $node->storage_key);
            $shape = $this->mapper->toFileNode($node, $principal);
            $serverSet['size'] = $shape['size'];
            $serverSet['blobId'] = $shape['blobId'];
            if (isset($shape['note'])) {
                $serverSet['note'] = $shape['note'];
            }
        }

        if ($tagDelta !== null) {
            $serverSet['tags'] = $this->tags->apply((string) $node->node_id, $tagDelta['add'], $tagDelta['remove']);
        }
        if ($modified !== null) {
            if (! $wantsContent) {
                $this->clientModified->stamp((string) $node->storage_key, $modified);
            }
            $serverSet['modified'] = $this->mapper->modified($node);
        }
        if ($tagDelta !== null || ($modified !== null && ! $wantsContent)) {
            $this->index->recordMetadataChange($node);
        }

        return $serverSet === [] ? null : $serverSet;
    }

    /**
     * Writes a file's content and returns its true sha256: a blob is
     * attached by streaming; note markdown under `.notes` (small, rewritten
     * with its frontmatter) keeps the string path. A full disk is the
     * overQuota SetError.
     *
     * @param  array{title?: string, tags?: list<string>}|null  $note
     */
    private function writeContent(string $username, string $key, string $name, ?array $note, ?string $blobId, mixed $size, ?\Closure $beforePlace = null): string
    {
        $expectedSize = is_int($size) ? $size : null;
        try {
            if ($blobId !== null && ! $this->notes->isNoteMarkdownKey($key, $name)) {
                if ($note !== null) {
                    throw new FileNodeSetError($this->invalidProperties('note is only valid on markdown files under .notes.', ['note']));
                }
                $remaining = ($this->blobReferences[$blobId] ?? 1) - 1;
                $this->blobReferences[$blobId] = max(0, $remaining);
                // The caller's destroy/rename runs right before the bytes land,
                // after every outcome that can still refuse the attach. #1517:
                // an outside write to a Docs document, detected on the next
                // yjs read; recorded only once the blob checks passed.
                // A file replaced at the same key is dropped only once the
                // new bytes are in place (the rename replaces it), so a
                // placement that fails leaves it as it was.
                $placed = null;
                $place = function () use ($beforePlace, $key, $username, &$placed): void {
                    if ($beforePlace !== null) {
                        $placed = $beforePlace(true);
                    }
                    $this->index->recordBeforeContentWrite($key, WriteActor::fromUsername($username));
                };
                $sha256 = $this->attacher->attach($username, $blobId, $key, $remaining <= 0, $expectedSize, $place)['sha256'];
                if ($placed instanceof \Closure) {
                    $placed();
                }

                return $sha256;
            }

            $blobContents = null;
            if ($blobId !== null) {
                $blob = $this->blobs->retrieve($username, $blobId);
                if ($blob === null) {
                    throw new FileNodeSetError($this->invalidProperties('Unknown blobId.', ['blobId']));
                }
                if ($expectedSize !== null && $expectedSize !== $blob['size']) {
                    throw new FileNodeSetError($this->invalidProperties('size does not match the blob.', ['size']));
                }
                $blobContents = $blob['contents'];
            }
            if ($beforePlace !== null) {
                $beforePlace();
            }
            $contents = $this->notes->contentsForWrite($key, $name, $note, $blobContents);
            $this->index->recordBeforeContentWrite($key, WriteActor::fromUsername($username));
            $this->storage->files()->put($key, $contents);

            return hash('sha256', $contents);
        } catch (StorageFullException) {
            throw new FileNodeSetError(['type' => 'overQuota', 'description' => 'The server has no space left for this file.']);
        } catch (FileNodeSetError $e) {
            throw $e;
        } catch (\Throwable $e) {
            throw StorageFullException::matches($e->getMessage()) || StorageFullException::fromThrowable($e) instanceof StorageFullException
                ? new FileNodeSetError(['type' => 'overQuota', 'description' => 'The server has no space left for this file.'])
                : $e;
        }
    }

    /**
     * @param  list<mixed>  $payloads
     * @return array<string, int>
     */
    private function countBlobReferences(array $payloads): array
    {
        $counts = [];
        foreach ($payloads as $payload) {
            $blobId = is_array($payload) ? ($payload['blobId'] ?? null) : null;
            if (is_string($blobId) && $blobId !== '') {
                $counts[$blobId] = ($counts[$blobId] ?? 0) + 1;
            }
        }

        return $counts;
    }

    /** Only POST /chat/channels/{channelId}/images writes chat image folders (#2495). */
    private function assertNotChatAttachmentKey(string $key): void
    {
        if (ChatAttachmentPaths::parseStorageKey($key) !== null) {
            throw new FileNodeSetError(['type' => 'forbidden', 'description' => 'Chat image folders are written by the server only.']);
        }
    }

    private function finalizeAttachmentFileName(JmapFileNode $node, JmapFileNode $parent): JmapFileNode
    {
        if ($node->is_dir) {
            return $node;
        }
        $parsed = DocAttachmentPaths::parseStorageKey((string) $parent->storage_key);
        if ($parsed === null || ! DocAttachmentPaths::isDocFolderKey((string) $parent->storage_key, $parsed['docNodeId'])) {
            return $node;
        }
        $ext = pathinfo((string) $node->name, PATHINFO_EXTENSION);
        $finalName = $node->node_id.($ext !== '' ? '.'.$ext : '');
        if ((string) $node->name === $finalName) {
            return $node;
        }
        $fromKey = (string) $node->storage_key;
        $toKey = $parent->storage_key.'/'.$finalName;
        if (! $this->storage->files()->move($fromKey, $toKey)) {
            throw new FileNodeSetError(['type' => 'serverFail', 'description' => 'Could not store the attachment.']);
        }
        $this->stars->rewritePathPrefix($fromKey, $toKey);

        return $this->index->recordMove($fromKey, $toKey) ?? $node;
    }

    /**
     * Sibling-uniqueness + onExists handling (§3.2.3). Returns the name to
     * use (possibly server-chosen for "rename"). Replacing a sibling is not
     * done here: `$pending` receives the destroy, which the caller runs only
     * once the write can no longer be refused (a failed attach must not
     * leave the old file destroyed).
     *
     * @param  array{username: string, role: string}  $principal
     * @param  array<string, mixed>  $payload
     */
    private function resolveCollision(
        JmapFileNode $parent,
        string $name,
        ?string $onExists,
        bool $onDestroyRemoveChildren,
        bool $compareCaseInsensitively,
        array $principal,
        array $payload,
        ?string $ignoreNodeId = null,
        bool $incomingIsFile = false,
        ?\Closure &$pending = null,
    ): string {
        $existing = $this->findSibling($parent, $name, $compareCaseInsensitively, $ignoreNodeId);
        if ($existing === null) {
            return $name;
        }

        switch ($onExists) {
            case 'replace':
                $pending = fn (bool $deferUnlink = false): ?\Closure => $this->replaceSibling($existing, $parent->storage_key.'/'.$name, $incomingIsFile, $principal, $onDestroyRemoveChildren, $deferUnlink);

                return $name;
            case 'rename':
                for ($i = 2; $i < 1000; $i++) {
                    $candidate = FileNodeNames::numbered($name, $i);
                    if ($this->findSibling($parent, $candidate, $compareCaseInsensitively, $ignoreNodeId) === null) {
                        return $candidate;
                    }
                }
                throw new FileNodeSetError(['type' => 'serverFail', 'description' => 'Could not allocate a unique name.']);
            case 'newest':
                $incoming = $payload['modified'] ?? null;
                $incomingTs = is_string($incoming) ? strtotime($incoming) : time();
                $existingTs = 0;
                try {
                    $existingTs = (int) $this->storage->files()->lastModified((string) $existing->storage_key);
                } catch (\Throwable) {
                }
                if ($incomingTs !== false && $incomingTs > $existingTs) {
                    $pending = fn (bool $deferUnlink = false): ?\Closure => $this->replaceSibling($existing, $parent->storage_key.'/'.$name, $incomingIsFile, $principal, $onDestroyRemoveChildren, $deferUnlink);

                    return $name;
                }
                throw new FileNodeSetError([
                    'type' => 'alreadyExists',
                    'description' => 'A newer sibling with this name exists.',
                    'existingId' => (string) $existing->node_id,
                ]);
            default:
                throw new FileNodeSetError([
                    'type' => 'alreadyExists',
                    'description' => 'A sibling with this name exists.',
                    'existingId' => (string) $existing->node_id,
                ]);
        }
    }

    /**
     * #1517: a file created over a file at the same key keeps the Docs state
     * there, so the new bytes are detected as an outside write.
     *
     * @param  array{username: string, role: string}  $principal
     */
    private function replaceSibling(JmapFileNode $existing, string $newKey, bool $incomingIsFile, array $principal, bool $onDestroyRemoveChildren, bool $deferUnlink = false): ?\Closure
    {
        $sameFile = $incomingIsFile && ! $existing->is_dir && (string) $existing->storage_key === $newKey;
        // With $deferUnlink the caller's rename replaces the file at this
        // key: nothing is unlinked now, and the returned step drops the old
        // node once the new bytes are in place. A grantee's replace still
        // moves the old file into the owner's trash first.
        if ($sameFile && $deferUnlink && $this->authorizer->memberGrantOwner('/'.$newKey, $principal) === null) {
            $this->guardDestroy($existing, $principal, $onDestroyRemoveChildren);

            return function () use ($existing, $newKey, $principal): void {
                // The pre-write hook already sealed the old bytes, which are gone now.
                $this->index->replaceKeepingDocsState($newKey, fn () => $this->relocator->afterHardDelete($newKey), WriteActor::fromPrincipal($principal), sealFirst: false);
                $this->destroyed[] = (string) $existing->node_id;
            };
        }
        $destroy = fn () => $this->destroyNode($existing, $principal, $onDestroyRemoveChildren);
        if ($sameFile) {
            $this->index->replaceKeepingDocsState($newKey, $destroy, WriteActor::fromPrincipal($principal), sealFirst: true);
        } else {
            $destroy();
        }
        $this->destroyed[] = (string) $existing->node_id;

        return null;
    }

    private function findSibling(JmapFileNode $parent, string $name, bool $caseInsensitive, ?string $ignoreNodeId): ?JmapFileNode
    {
        foreach ($this->index->liveChildren((string) $parent->node_id) as $child) {
            if ($ignoreNodeId !== null && (string) $child->node_id === $ignoreNodeId) {
                continue;
            }
            $matches = $caseInsensitive
                ? mb_strtolower((string) $child->name) === mb_strtolower($name)
                : (string) $child->name === $name;
            if ($matches) {
                return $child;
            }
        }

        return null;
    }

    /**
     * @param  list<string>  $properties
     * @return array<string, mixed>
     */
    private function invalidProperties(string $description, array $properties = []): array
    {
        return ['type' => 'invalidProperties', 'description' => $description, 'properties' => $properties];
    }

    /**
     * Tags are metadata: whoever may write the item may tag it, the owner and Team members
     * (structure rights) and internal people it is shared with at edit level. Guests never
     * (their projection has no tags and the guest write path refuses the property).
     *
     * @param  array{username: string, role: string}  $principal
     */
    private function mayChangeTags(string $storageKey, array $principal): bool
    {
        if (strtolower($principal['role']) === 'guest') {
            return false;
        }
        $rights = $this->mapper->rightsFor($storageKey, $principal);

        return $rights['mayRename'] || $rights['mayModifyContent'];
    }
}
