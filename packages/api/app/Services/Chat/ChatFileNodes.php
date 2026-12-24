<?php

declare(strict_types=1);

namespace App\Services\Chat;

use App\Models\JmapFileNode;
use App\Providers\RequestTimingServiceProvider;
use App\Services\Drive\DriveSharePathScope;

/**
 * Live Drive files by node id, in one query, for chat file attachments (#1625).
 * A folder, a deleted node and a node in a product trash or archived Project
 * folder are not returned: to chat they do not exist.
 */
final class ChatFileNodes
{
    public function __construct(private readonly DriveSharePathScope $scope) {}

    /**
     * @param  list<string>  $nodeIds
     * @return array<string, JmapFileNode> node id => node
     */
    public function liveFiles(array $nodeIds): array
    {
        $nodeIds = array_values(array_unique(array_filter($nodeIds, static fn (string $id): bool => $id !== '')));
        if ($nodeIds === []) {
            return [];
        }
        $files = [];
        foreach (JmapFileNode::query()->whereIn('node_id', $nodeIds)->whereNull('deleted_at')->where('is_dir', false)->get() as $node) {
            if (! $this->scope->isInert($this->pathOf($node))) {
                $files[(string) $node->node_id] = $node;
            }
        }

        return $files;
    }

    public function pathOf(JmapFileNode $node): string
    {
        return $this->scope->normalize('/'.ltrim((string) $node->storage_key, '/'));
    }

    public static function mediaType(JmapFileNode $node): string
    {
        return RequestTimingServiceProvider::mimeTypes()->detectMimeTypeFromPath((string) $node->name) ?? 'application/octet-stream';
    }
}
