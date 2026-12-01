<?php

declare(strict_types=1);

namespace App\Services\Chat;

use App\Services\LinkPreviews\LinkPreviewService;
use App\Services\LinkPreviews\LinkPreviewSnapshot;
use App\Services\LinkPreviews\LinkPreviewUrls;

/**
 * Outside link previews on chat messages (#2492). A message embeds only
 * previews the server issued to its sender, and only while the body still
 * holds the previewed URL (normalized exact match, never a prefix).
 */
final class ChatMessagePreviews
{
    public function __construct(private readonly LinkPreviewService $previews) {}

    /**
     * The previews a new message embeds. Unknown, expired, foreign and
     * malformed ids are dropped silently; the same URL twice gives one preview.
     *
     * @param  list<string>  $ids
     * @return list<array<string, mixed>>
     */
    public function forNewMessage(string $username, array $ids, string $body): array
    {
        $ids = array_slice(array_values(array_unique($ids)), 0, LinkPreviewService::MAX_PREVIEWS_PER_MESSAGE);
        if ($ids === []) {
            return [];
        }

        $kept = [];
        foreach ($this->previews->resolveIssued($username, $ids) as $issued) {
            $preview = LinkPreviewSnapshot::sanitize($issued);
            $normalized = $preview !== null ? LinkPreviewUrls::normalize((string) $preview['url']) : null;
            if ($preview === null || $normalized === null || isset($kept[$normalized])) {
                continue;
            }
            if (LinkPreviewUrls::bodyContains($body, (string) $preview['url'])) {
                $kept[$normalized] = $preview;
            }
        }

        return array_values($kept);
    }

    /**
     * The message now embeds these previews: their images count as used.
     *
     * @param  list<array<string, mixed>>  $previews
     */
    public function markUsed(array $previews): void
    {
        if ($previews !== []) {
            $this->previews->markImagesUsed($previews);
        }
    }

    /**
     * An edit keeps the snapshot of every URL that stays in the body and
     * fetches nothing again.
     *
     * @param  list<array<string, mixed>>  $previews
     * @return list<array<string, mixed>>
     */
    public static function keptAfterEdit(array $previews, string $body): array
    {
        return array_values(array_filter(
            $previews,
            static fn (array $preview): bool => LinkPreviewUrls::bodyContains($body, (string) ($preview['url'] ?? '')),
        ));
    }
}
