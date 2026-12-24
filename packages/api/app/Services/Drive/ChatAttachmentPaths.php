<?php

declare(strict_types=1);

namespace App\Services\Drive;

use App\Services\Admin\AdminConstants;

/**
 * Hidden chat image tree (#2495): /{users|groups}/{principal}/.attachments/{chat-…|dm-…}/…
 *
 * The prefix is the channel collection owner (`users/{owner}` for personal
 * channels and DMs, `groups/{slug}` for Team channels). Channel ids start with
 * `chat-` or `dm-`, so these folders never clash with Doc folders (`fn-<32hex>`).
 * Read access comes from the channel (DriveShareAuthorizer); only the server
 * writes here (ChatAttachmentsService).
 */
final class ChatAttachmentPaths
{
    /**
     * @return array{kind: string, principal: string, prefix: string, channelId: string, isFolder: bool}|null
     */
    public static function parseStorageKey(string $key): ?array
    {
        $key = self::normalizeKey($key);
        if (preg_match('#^(users|groups)/([^/]+)/\.attachments/((?:chat|dm)-[A-Za-z0-9-]+)(/.*)?$#', $key, $matches) !== 1) {
            return null;
        }

        return [
            'kind' => $matches[1],
            'principal' => $matches[2],
            'prefix' => $matches[1].'/'.$matches[2],
            'channelId' => $matches[3],
            'isFolder' => ($matches[4] ?? '') === '',
        ];
    }

    public static function folderKey(string $principalPrefix, string $channelId): string
    {
        return DocAttachmentPaths::folderKey($principalPrefix, $channelId);
    }

    /**
     * Drive prefix of a CalDAV principal uri: `principals/groups/{slug}` →
     * `groups/{slug}`, `principals/{user}` → `users/{user}`.
     */
    public static function prefixForPrincipalUri(string $principalUri): ?string
    {
        if (str_starts_with($principalUri, AdminConstants::GROUP_PREFIX)) {
            $slug = substr($principalUri, strlen(AdminConstants::GROUP_PREFIX));

            return $slug !== '' && ! str_contains($slug, '/') ? 'groups/'.$slug : null;
        }
        if (str_starts_with($principalUri, 'principals/')) {
            $user = substr($principalUri, strlen('principals/'));

            return $user !== '' && ! str_contains($user, '/') ? 'users/'.$user : null;
        }

        return null;
    }

    private static function normalizeKey(string $key): string
    {
        return trim(str_replace('\\', '/', $key), '/');
    }
}
