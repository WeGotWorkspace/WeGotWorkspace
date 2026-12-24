<?php

declare(strict_types=1);

namespace App\Services\Jmap\FileNodes;

use App\Models\JmapFileNode;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\JmapRequestContext;

/**
 * Per-file version check (#1500), a WGW extension to draft-14 behind
 * https://wegotworkspace.org/jmap/filenode-version-check: the FileNode/set
 * update property `expectedBlobId` and the SetError `versionMismatch`
 * (`existingId`, `existingBlobId`). The argument `destroyExpectedBlobIds`
 * does the same for a destroy, which has no object of its own to carry it.
 *
 * Not `ifInState` (account-wide) and not onExists "newest" (timestamps
 * only; a missing `modified` defaults to now, so it behaves like replace).
 */
final class FileNodeVersionCheck
{
    /** FileNode/set argument: node id => the blobId the client saw, for ids in `destroy`. */
    public const DESTROY_ARGUMENT = 'destroyExpectedBlobIds';

    public function __construct(
        private readonly FileNodeMapper $mapper,
        private readonly JmapRequestContext $context,
        private readonly FileNodeContentClaims $claims,
    ) {}

    /**
     * The update keys allowed for this request: `expectedBlobId` only when
     * the capability is in `using`. Without it the key stays unknown and the
     * update fails with invalidProperties — never accepted and ignored,
     * which would be a plain overwrite.
     *
     * @param  list<string>  $base
     * @return list<string>
     */
    public function supportedUpdateProps(array $base): array
    {
        return $this->context->uses(JmapCapabilities::FILENODE_VERSION_CHECK)
            ? [...$base, 'expectedBlobId']
            : $base;
    }

    /**
     * The versions a destroy expects. Every refusal is for the whole call: an
     * argument that is accepted and ignored would be a plain delete.
     *
     * @param  array<string, mixed>  $args
     * @param  list<mixed>  $destroy
     * @return array<string, string>
     *
     * @throws JmapMethodException
     */
    public function destroyVersions(array $args, array $destroy): array
    {
        $versions = $args[self::DESTROY_ARGUMENT] ?? null;
        if ($versions === null) {
            return [];
        }
        if (! $this->context->uses(JmapCapabilities::FILENODE_VERSION_CHECK)) {
            throw new JmapMethodException('invalidArguments', self::DESTROY_ARGUMENT.' needs '.JmapCapabilities::FILENODE_VERSION_CHECK.' in using.');
        }
        if (! is_array($versions)) {
            throw new JmapMethodException('invalidArguments', self::DESTROY_ARGUMENT.' must be an object of node id to blobId.');
        }
        $expected = [];
        foreach ($versions as $nodeId => $blobId) {
            if (! is_string($blobId) || $blobId === '' || ! in_array((string) $nodeId, $destroy, true)) {
                throw new JmapMethodException('invalidArguments', self::DESTROY_ARGUMENT.' must give a blobId for ids that are in destroy.');
            }
            $expected[(string) $nodeId] = $blobId;
        }

        return $expected;
    }

    /**
     * Fails the update or destroy unless the node still has the expected blobId. A
     * hash-pending node always mismatches: its id carries size and mtime, a
     * weak version for files written outside WGW.
     */
    public function guard(JmapFileNode $node, mixed $expected): void
    {
        if (! is_string($expected) || $expected === '') {
            throw new FileNodeSetError(['type' => 'invalidProperties', 'description' => 'expectedBlobId must be a blobId.', 'properties' => ['expectedBlobId']]);
        }
        if ($node->is_dir) {
            throw new FileNodeSetError(['type' => 'invalidProperties', 'description' => 'Directory nodes have no blobId.', 'properties' => ['expectedBlobId']]);
        }
        $current = $this->mapper->blobId($node);
        if ((bool) $node->hash_pending || strlen($current) !== strlen($expected) || ! hash_equals($current, $expected)) {
            throw $this->mismatch($node, $current);
        }
    }

    /**
     * Commit point of a guarded write: a compare-and-swap on the row the
     * guard read. Of two writers holding the same expectedBlobId only one
     * wins; the other fails here, before any byte or name changed. The
     * claim leaves the node hash-pending, so a writer that read after it
     * mismatches too until the write records the true hash.
     *
     * @throws FileNodeSetError
     */
    public function claim(JmapFileNode $loaded): void
    {
        if ($this->claims->claim($loaded)) {
            return;
        }
        $fresh = JmapFileNode::query()->where('node_id', $loaded->node_id)->first() ?? $loaded;

        throw $this->mismatch($fresh, $this->mapper->blobId($fresh));
    }

    /**
     * Commit point of a guarded destroy: like claim(), but without a hash
     * job. Returns the change_seq the claim wrote, for assertClaimHeld().
     *
     * @throws FileNodeSetError
     */
    public function claimForDestroy(JmapFileNode $loaded): int
    {
        $seq = $this->claims->claimForDestroy($loaded);
        if ($seq !== null) {
            return $seq;
        }
        $fresh = JmapFileNode::query()->where('node_id', $loaded->node_id)->first() ?? $loaded;

        throw $this->mismatch($fresh, $this->mapper->blobId($fresh));
    }

    /**
     * Fails unless the destroy's claim is still the row's state, right
     * before the bytes are touched.
     *
     * @throws FileNodeSetError
     */
    public function assertClaimHeld(JmapFileNode $loaded, int $seq): void
    {
        if ($this->claims->holdsClaim($loaded, $seq)) {
            return;
        }
        // Before the answer, so its blobId is the true one: the row would stay pending for good.
        $this->claims->releaseLostClaim($loaded);
        $fresh = JmapFileNode::query()->where('node_id', $loaded->node_id)->first() ?? $loaded;

        throw $this->mismatch($fresh, $this->mapper->blobId($fresh));
    }

    public function clearTombstonePending(JmapFileNode $loaded): void
    {
        $this->claims->clearTombstonePending($loaded);
    }

    /**
     * Rolls a claim back when the write failed before the content changed.
     */
    public function release(JmapFileNode $loaded): void
    {
        $this->claims->release($loaded);
    }

    private function mismatch(JmapFileNode $node, string $current): FileNodeSetError
    {
        return new FileNodeSetError([
            'type' => 'versionMismatch',
            'description' => 'The file changed since the client read it; nothing was overwritten or deleted.',
            'existingId' => (string) $node->node_id,
            'existingBlobId' => $current,
        ]);
    }
}
