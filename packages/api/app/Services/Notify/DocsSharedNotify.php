<?php

declare(strict_types=1);

namespace App\Services\Notify;

/**
 * docs.shared: who shared which file or folder. A row keeps the sharer's
 * username, the share and the node (#3034); the file's name and path are
 * read when the row is shown.
 */
final class DocsSharedNotify
{
    /**
     * @param  string  $path  the shared path, only to pick the app the link opens
     * @return array{
     *     actorUsername: string,
     *     shareId: string,
     *     nodeId: string,
     *     navigate: string,
     *     tag: string
     * }
     */
    public static function eventData(string $actorUsername, string $path, string $nodeId, string $shareId): array
    {
        $isDoc = str_ends_with(strtolower($path), '.md');

        return [
            'actorUsername' => strtolower(trim($actorUsername)),
            'shareId' => $shareId,
            'nodeId' => $nodeId,
            'navigate' => $isDoc ? '/docs' : '/drive',
            'tag' => 'docs.shared:'.$shareId,
        ];
    }

    /**
     * @param  array<string, mixed>  $data
     * @return array{title: string, body: string|null}
     */
    public static function formatCopy(array $data): array
    {
        $actor = trim((string) ($data['actor'] ?? ''));
        if ($actor === '') {
            $actor = 'Someone';
        }
        $fileName = trim((string) ($data['fileName'] ?? ''));
        $path = trim((string) ($data['path'] ?? ''));
        if ($fileName === '') {
            $fileName = $path !== '' ? (basename($path) ?: $path) : 'a document';
        }

        return [
            'title' => $actor.' shared '.$fileName.' with you',
            'body' => self::pathSubtitle($path !== '' ? $path : $fileName, $fileName),
        ];
    }

    public static function pathSubtitle(string $path, string $name): ?string
    {
        $normalized = trim($path);
        if ($normalized === '' || $normalized === $name) {
            return null;
        }

        return $normalized;
    }
}
