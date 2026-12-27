<?php

declare(strict_types=1);

namespace App\Services\Notify;

use App\Models\GroupMember;
use App\Models\Principal;
use App\Services\Admin\AdminConstants;
use App\Services\Threads\ThreadNotifier;

/**
 * Structured facts + copy for docs.thread_activity: comment/suggestion/reply on a doc.
 *
 * `docs.mentioned` / `sheets.mentioned` (#2591) are written by DocsThreadEventEmitter
 * from {@see mentionUsernamesFromBody}, only for people who may read the file.
 * Mentions are still not persisted on the thread (#801 / Goal #549).
 */
final class DocsThreadActivityNotify
{
    public const ACTION = 'thread_activity';

    public const PREVIEW_MAX = ThreadNotifier::SNIPPET_MAX;

    /**
     * What the row keeps (#3034): ids and the actor's username. The file's
     * name and path and the comment's text are read when the row is shown.
     *
     * @param  list<string>  $recipients
     * @return array{
     *     recipients: list<string>,
     *     actorUsername: string,
     *     nodeId: string,
     *     threadId: string,
     *     messageId: string,
     *     kind: string,
     *     isReply: bool,
     *     navigate: string,
     *     tag: string,
     *     dedupe_key: string,
     *     supersede: true
     * }
     */
    public static function eventData(
        string $actorUsername,
        string $nodeId,
        string $threadId,
        string $messageId,
        string $kind,
        bool $isReply,
        array $recipients,
    ): array {
        return [
            'recipients' => $recipients,
            'actorUsername' => strtolower(trim($actorUsername)),
            'nodeId' => $nodeId,
            'threadId' => $threadId,
            'messageId' => $messageId,
            'kind' => $kind,
            'isReply' => $isReply,
            'navigate' => self::navigate($nodeId),
            'tag' => self::tag($threadId),
            'dedupe_key' => self::dedupeKey($threadId),
            'supersede' => true,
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
        $kind = trim((string) ($data['kind'] ?? 'comment'));
        $isReply = ($data['isReply'] ?? false) === true;
        $snippet = isset($data['snippet']) && is_string($data['snippet']) ? trim($data['snippet']) : '';

        $noun = $kind === 'suggestion' ? 'suggestion' : 'comment';
        $titleRest = $isReply
            ? ' replied on '.$fileName
            : ' left a '.$noun.' on '.$fileName;

        return [
            'title' => $actor.$titleRest,
            'body' => $snippet !== '' ? $snippet : null,
        ];
    }

    /**
     * Docs link for the notification, by FileNode id, so the link still opens
     * the doc after a rename or move (#1751). Never by path (#3034).
     */
    public static function navigate(string $nodeId): string
    {
        return preg_match('/^fn-[0-9a-f]{32}$/', $nodeId) === 1 ? '/docs?id='.$nodeId : '/docs';
    }

    public static function dedupeKey(string $threadId): string
    {
        return 'docs.thread_activity:'.trim($threadId);
    }

    public static function tag(string $threadId): string
    {
        return self::dedupeKey($threadId);
    }

    /**
     * Path ACL owners as resolved by Drive path roots: personal owner, or all
     * group members for `/groups/{slug}/…` (group-owned docs).
     *
     * @return list<string>
     */
    public static function pathAclOwnerUsernames(string $path): array
    {
        $segments = explode('/', ltrim($path, '/'));
        $root = $segments[0];
        $owner = strtolower(trim((string) ($segments[1] ?? '')));
        if ($owner === '') {
            return [];
        }
        if ($root === 'users') {
            return [$owner];
        }
        if ($root === 'groups') {
            return self::usernamesForGroupSlug($owner);
        }

        return [];
    }

    /**
     * Cheap @token scan for auto-subscribe; unknown tokens ignored.
     *
     * @return list<string>
     */
    public static function mentionUsernamesFromBody(string $body): array
    {
        if ($body === '' || ! preg_match_all('/(?:^|[\s([{])@([a-zA-Z0-9._-]+)/u', $body, $matches)) {
            return [];
        }
        $out = [];
        foreach ($matches[1] as $token) {
            $username = strtolower(trim((string) $token));
            if ($username === '' || isset($out[$username])) {
                continue;
            }
            if (Principal::forUsername($username) === null) {
                continue;
            }
            $out[$username] = $username;
        }

        return array_values($out);
    }

    /**
     * @param  list<string>  $owners
     * @param  list<string>  $participants
     * @param  list<string>  $mentions
     * @return list<string>
     */
    public static function unionRecipients(array $owners, array $participants, array $mentions = []): array
    {
        $out = [];
        foreach ([$owners, $participants, $mentions] as $set) {
            foreach ($set as $username) {
                $trimmed = strtolower(trim($username));
                if ($trimmed !== '') {
                    $out[$trimmed] = $trimmed;
                }
            }
        }

        return array_values($out);
    }

    /**
     * @return list<string>
     */
    private static function usernamesForGroupSlug(string $slug): array
    {
        $uri = AdminConstants::GROUP_PREFIX.$slug;

        return array_values(GroupMember::query()
            ->join('principals as g', 'g.id', '=', 'groupmembers.principal_id')
            ->join('principals as m', 'm.id', '=', 'groupmembers.member_id')
            ->where('g.uri', $uri)
            ->pluck('m.uri')
            ->map(static fn (mixed $uri): string => str_replace('principals/', '', (string) $uri))
            ->map(static fn (string $username): string => strtolower(trim($username)))
            ->filter(static fn (string $username): bool => $username !== '')
            ->unique()
            ->all());
    }
}
