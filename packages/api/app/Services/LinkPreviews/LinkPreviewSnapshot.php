<?php

declare(strict_types=1);

namespace App\Services\LinkPreviews;

/**
 * The wire and storage shape of one preview (#2492, contract LinkPreview):
 * `{id, url, title, description?, siteName?, image?: {id, width, height}, icon?: {id}}`.
 * Anything else is dropped, so a stored X-WGW-PREVIEWS value can never carry
 * more than the contract.
 */
final class LinkPreviewSnapshot
{
    private const IMAGE_ID = '/^[0-9a-f]{64}$/';

    /**
     * @return list<array<string, mixed>>
     */
    public static function sanitizeList(mixed $raw): array
    {
        if (! is_array($raw)) {
            return [];
        }
        $previews = [];
        foreach ($raw as $entry) {
            $preview = self::sanitize($entry);
            if ($preview !== null) {
                $previews[] = $preview;
            }
        }

        return $previews;
    }

    /**
     * @return array<string, mixed>|null
     */
    public static function sanitize(mixed $entry): ?array
    {
        if (! is_array($entry)) {
            return null;
        }
        foreach (['id', 'url', 'title'] as $required) {
            if (! is_string($entry[$required] ?? null) || $entry[$required] === '') {
                return null;
            }
        }
        $preview = ['id' => $entry['id'], 'url' => $entry['url'], 'title' => $entry['title']];
        foreach (['description', 'siteName'] as $optional) {
            if (is_string($entry[$optional] ?? null) && $entry[$optional] !== '') {
                $preview[$optional] = $entry[$optional];
            }
        }
        $image = $entry['image'] ?? null;
        if (is_array($image) && self::isImageId($image['id'] ?? null) && is_int($image['width'] ?? null) && is_int($image['height'] ?? null)) {
            $preview['image'] = ['id' => $image['id'], 'width' => $image['width'], 'height' => $image['height']];
        }
        $icon = $entry['icon'] ?? null;
        if (is_array($icon) && self::isImageId($icon['id'] ?? null)) {
            $preview['icon'] = ['id' => $icon['id']];
        }

        return $preview;
    }

    private static function isImageId(mixed $id): bool
    {
        return is_string($id) && preg_match(self::IMAGE_ID, $id) === 1;
    }
}
