<?php

declare(strict_types=1);

namespace App\Services\Versions;

use App\Exceptions\ApiHttpException;
use App\Models\FileVersion;
use App\Models\JmapFileNode;
use App\Services\Drive\DriveShareAuthorizer;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Storage\StoragePaths;

/**
 * Who may see a file's history (Epic #2399, spec § Who sees history): edit
 * access to the document and a principal that is not a guest. History holds
 * text that was later removed, so viewers, commenters and every share-link
 * guest session (edit guests included) get 404, never 403: a caller without
 * history access cannot tell whether a file or version exists.
 */
final class VersionAccess
{
    public function __construct(
        private readonly FileNodeIndexService $fileNodes,
        private readonly DriveShareAuthorizer $authorizer,
        private readonly StoragePaths $paths,
    ) {}

    /**
     * The live file node, when the principal may see its history.
     *
     * @param  array{username: string, role: string}  $principal
     */
    public function nodeFor(string $nodeId, array $principal): JmapFileNode
    {
        $node = $this->fileNodes->liveByNodeId($nodeId);
        if ($node === null || $node->is_dir) {
            self::notFound();
        }
        $this->assertMaySeeHistory($node, $principal);

        return $node;
    }

    /**
     * A version and the live node of its document, when the principal may
     * see that document's history.
     *
     * @param  array{username: string, role: string}  $principal
     * @return array{0: FileVersion, 1: JmapFileNode}
     */
    public function versionFor(string $versionId, array $principal): array
    {
        $version = FileVersion::query()->where('version_id', $versionId)->first();
        if ($version === null) {
            self::notFound();
        }

        return [$version, $this->nodeFor((string) $version->document_id, $principal)];
    }

    /** @param  array{username: string, role: string}  $principal */
    public function assertMaySeeHistory(JmapFileNode $node, array $principal): void
    {
        if (strtolower(trim($principal['role'])) === 'guest') {
            self::notFound();
        }
        try {
            $rights = $this->authorizer->effectiveRights($this->virtualPath($node), $principal);
        } catch (\InvalidArgumentException) {
            self::notFound();
        }
        if (! $rights['mayEditContent']) {
            self::notFound();
        }
    }

    /**
     * Whether a principal id may edit the document: `X-Wgw-Editors` keeps
     * only these. Unknown ids and share-link guests are dropped.
     */
    public function mayEdit(JmapFileNode $node, string $principalId): bool
    {
        if ($principalId === '' || str_contains($principalId, ':') || str_contains($principalId, '/')) {
            return false;
        }
        try {
            return $this->authorizer->effectiveRights($this->virtualPath($node), ['username' => $principalId, 'role' => 'user'])['mayEditContent'];
        } catch (\InvalidArgumentException) {
            return false;
        }
    }

    public function virtualPath(JmapFileNode $node): string
    {
        return $this->paths->normalizeVirtualPath('/'.(string) $node->storage_key);
    }

    public static function notFound(): never
    {
        throw new ApiHttpException(404, 'Version history not found.', 'not_found');
    }
}
