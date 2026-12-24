<?php

declare(strict_types=1);

namespace App\Services\Chat;

/**
 * Read side of Drive file references (#1625): `ChatMessage.files`, computed for
 * one reader on every read. Nodes of a whole page are resolved in one batch.
 * `unavailable` carries no name, type or size and looks the same for a deleted
 * or trashed file and for a reader without access.
 */
final class ChatFileRefs
{
    public function __construct(
        private readonly ChatFileNodes $nodes,
        private readonly ChatFileOpenCheck $openCheck,
    ) {}

    /**
     * @param  list<list<string>>  $nodeIdsPerMessage
     * @return list<list<array{nodeId: string, state: string, name?: string, type?: string, size?: int}>>
     */
    public function forReader(string $reader, array $nodeIdsPerMessage): array
    {
        $all = [];
        foreach ($nodeIdsPerMessage as $ids) {
            array_push($all, ...$ids);
        }
        $files = $this->nodes->liveFiles($all);
        $paths = [];
        foreach ($files as $nodeId => $node) {
            $paths[$nodeId] = $this->nodes->pathOf($node);
        }
        $open = $paths === [] ? [] : ($this->openCheck->canOpenMany([$reader], array_values(array_unique($paths)))[strtolower($reader)] ?? []);

        $result = [];
        foreach ($nodeIdsPerMessage as $ids) {
            $refs = [];
            foreach ($ids as $nodeId) {
                $node = $files[$nodeId] ?? null;
                if ($node === null || ! ($open[$paths[$nodeId]] ?? false)) {
                    $refs[] = ['nodeId' => $nodeId, 'state' => 'unavailable'];

                    continue;
                }
                $refs[] = [
                    'nodeId' => $nodeId,
                    'state' => 'open',
                    'name' => (string) $node->name,
                    'type' => ChatFileNodes::mediaType($node),
                    'size' => max(0, (int) ($node->size_bytes ?? 0)),
                ];
            }
            $result[] = $refs;
        }

        return $result;
    }
}
