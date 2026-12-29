<?php

declare(strict_types=1);

namespace App\Services\Chat;

use App\Models\ChatChannelMeta;

/**
 * Structured facts + copy for chat.message_posted: who/where title, message snippet.
 * A message with images and no text reads "sent a photo" / "sent {n} photos" (#2495);
 * with only Drive files "shared a file" / "shared {n} files"; with both "sent a photo and 2 files" (#1625).
 */
final class ChatMessagePostedNotify
{
    public const PREVIEW_MAX = 140;

    /**
     * @return array{
     *     actor: string,
     *     actorUsername: string,
     *     channelKind: string,
     *     channelName: string,
     *     channelUri: string,
     *     snippet: string,
     *     attachmentCount: int,
     *     fileCount: int,
     *     isDm: bool,
     *     messageId: string,
     *     navigate: string,
     *     tag: string
     * }
     */
    public static function eventData(
        string $channelUri,
        string $kind,
        string $channelName,
        string $authorUsername,
        string $authorDisplayName,
        string $body,
        string $messageUid,
        int $attachmentCount = 0,
        int $fileCount = 0,
    ): array {
        $preview = mb_substr(trim($body), 0, self::PREVIEW_MAX);
        if ($preview === '') {
            $preview = self::emptyBodySnippet($attachmentCount, $fileCount);
        }
        $authorLabel = trim($authorDisplayName) !== '' ? trim($authorDisplayName) : $authorUsername;
        $isDm = self::isDirectMessage($channelUri, $kind);

        return [
            'actor' => $authorLabel,
            'actorUsername' => $authorUsername,
            'channelKind' => $kind,
            'channelName' => trim($channelName),
            'channelUri' => $channelUri,
            'snippet' => $preview,
            'attachmentCount' => max(0, $attachmentCount),
            'fileCount' => max(0, $fileCount),
            'isDm' => $isDm,
            'messageId' => $messageUid,
            'navigate' => self::navigate($channelUri, $kind, $authorUsername),
            'tag' => 'chat.message:'.$messageUid,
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
        $isDm = ($data['isDm'] ?? false) === true
            || self::isDirectMessage(
                (string) ($data['channelUri'] ?? ''),
                (string) ($data['channelKind'] ?? ''),
            );
        $where = self::channelTitle(
            (string) ($data['channelKind'] ?? ''),
            (string) ($data['channelName'] ?? ''),
        );
        $snippet = trim((string) ($data['snippet'] ?? ''));
        if ($snippet === '') {
            $snippet = 'New message';
        }

        return [
            'title' => $isDm
                ? $actor.' sent you a direct message'
                : $actor.' sent a message in '.$where,
            'body' => $snippet,
        ];
    }

    /**
     * Never names a file: a recipient who cannot open it would learn its name.
     */
    public static function emptyBodySnippet(int $attachmentCount, int $fileCount = 0): string
    {
        $photos = match (true) {
            $attachmentCount === 1 => 'a photo',
            $attachmentCount > 1 => $attachmentCount.' photos',
            default => '',
        };
        $files = match (true) {
            $fileCount === 1 => 'a file',
            $fileCount > 1 => $fileCount.' files',
            default => '',
        };

        return match (true) {
            $photos !== '' && $files !== '' => 'sent '.$photos.' and '.$files,
            $photos !== '' => 'sent '.$photos,
            $files !== '' => 'shared '.$files,
            default => 'New message',
        };
    }

    public static function navigate(string $channelUri, string $kind, string $authorUsername): string
    {
        if (self::isDirectMessage($channelUri, $kind)) {
            return '/meet/dms/'.rawurlencode(strtolower($authorUsername));
        }
        $public = rawurlencode(ChatCollectionUris::publicUriSegment($channelUri));
        if ($kind === ChatChannelMeta::KIND_MEETING) {
            return '/meet/meetings/'.$public;
        }

        return '/meet/channels/'.$public;
    }

    public static function isDirectMessage(string $channelUri, string $kind): bool
    {
        return $kind === ChatChannelMeta::KIND_DM
            || str_starts_with($channelUri, ChatCollectionUris::PREFIX_DM);
    }

    private static function channelTitle(string $kind, string $channelName): string
    {
        $name = trim($channelName);
        if ($name === '') {
            $name = 'chat';
        }
        if ($kind === ChatChannelMeta::KIND_MEETING) {
            return $name;
        }

        return '#'.mb_strtolower($name);
    }
}
