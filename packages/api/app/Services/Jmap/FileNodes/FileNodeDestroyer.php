<?php

declare(strict_types=1);

namespace App\Services\Jmap\FileNodes;

use App\Models\JmapFileNode;
use App\Storage\WgwStorage;

/**
 * Removes one node for FileNode/set: a `destroy`, or the sibling a create or
 * move replaces. A grantee's destroy goes to the owner's trash; any other is a
 * hard delete. With an expected blobId the row is claimed first, and the claim
 * is checked again right before the bytes move ({@see FileNodeVersionCheck}).
 */
final class FileNodeDestroyer
{
    public function __construct(
        private readonly FileNodeIndexService $index,
        private readonly FileNodeMapper $mapper,
        private readonly WgwStorage $storage,
        private readonly FileNodeRelocator $relocator,
        private readonly FileNodeVersionCheck $versionCheck,
    ) {}

    /**
     * @param  array{username: string, role: string}  $principal
     *
     * @throws FileNodeSetError
     */
    public function destroy(JmapFileNode $node, array $principal, bool $onDestroyRemoveChildren, ?string $expectedBlobId = null): void
    {
        $key = (string) $node->storage_key;
        $this->guard($node, $principal, $onDestroyRemoveChildren);
        $claimed = $expectedBlobId !== null;
        $claimedSeq = null;
        if ($claimed) {
            $this->versionCheck->guard($node, $expectedBlobId);
            $claimedSeq = $this->versionCheck->claimForDestroy($node);
        }
        $assertHeld = function () use ($node, $claimedSeq): void {
            if ($claimedSeq === null) {
                return;
            }
            try {
                $this->versionCheck->assertClaimHeld($node, $claimedSeq);
            } catch (FileNodeSetError $e) {
                throw new FileNodeClaimLost($e);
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
        } catch (FileNodeClaimLost $e) {
            // No release(): it would clear a pending state someone else owns. assertClaimHeld
            // already cleared the one that was ours.
            throw $e->error;
        } catch (\Throwable $e) {
            if ($claimed) {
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
     * The refusals that need no version: root, rights, and children.
     *
     * @param  array{username: string, role: string}  $principal
     *
     * @throws FileNodeSetError
     */
    public function guard(JmapFileNode $node, array $principal, bool $onDestroyRemoveChildren): void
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
}
