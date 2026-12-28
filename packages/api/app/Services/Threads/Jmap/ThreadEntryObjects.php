<?php

declare(strict_types=1);

namespace App\Services\Threads\Jmap;

use App\Services\Docs\DocsThreadRepository;
use App\Services\Threads\ThreadEntryPresenter;
use App\Services\Threads\ThreadSubject;

/**
 * The one JMAP `ThreadEntry` object for every subject (#3224, docs/architecture/threads.md).
 *
 * A shared subject's entry (a task comment) keeps the shape of the shared thread service and
 * gains `subjectType` and `subjectId`. A Docs thread becomes its root entry (kind `comment` or
 * `suggestion`, carrying the thread's anchor, resolved and archived state and reactions) plus
 * one `reply` entry per reply. Properties that do not apply to a subject are null.
 */
final class ThreadEntryObjects
{
    public const FILE = 'file';

    private const DOC_ONLY = [
        'resolved' => null,
        'archived' => null,
        'changeId' => null,
        'anchorText' => null,
        'anchorFrom' => null,
        'anchorTo' => null,
        'anchorOccurrence' => null,
    ];

    /**
     * @param  array<string, mixed>  $entry  {@see ThreadEntryPresenter}
     * @return array<string, mixed>
     */
    public static function fromShared(array $entry, ThreadSubject $subject): array
    {
        return [
            'id' => $entry['id'],
            'subjectType' => $subject->type,
            'subjectId' => $subject->id,
            ...$entry,
            ...self::DOC_ONLY,
        ];
    }

    /**
     * Thread order: each root, then its replies.
     *
     * @param  list<array<string, mixed>>  $threads  {@see DocsThreadRepository::list()}
     * @return list<array<string, mixed>>
     */
    public static function fromDocsThreads(array $threads, string $path): array
    {
        $out = [];
        foreach ($threads as $thread) {
            $messages = is_array($thread['messages'] ?? null) ? array_values($thread['messages']) : [];
            $root = $messages[0] ?? ['body' => '', 'createdAt' => $thread['createdAt'] ?? ''];
            $out[] = [
                ...self::docsMessage($path, (string) $thread['id'], (string) $thread['kind'], null, $root, $thread['createdBy'] ?? []),
                'reactions' => array_map(static fn (array $reaction): array => [
                    'emoji' => (string) ($reaction['emoji'] ?? ''),
                    'authors' => array_values(array_map('strval', $reaction['userIds'] ?? [])),
                ], is_array($thread['reactions'] ?? null) ? $thread['reactions'] : []),
                'resolved' => (bool) ($thread['resolved'] ?? false),
                'archived' => (bool) ($thread['archived'] ?? false),
                'changeId' => $thread['changeId'] ?? null,
                'anchorText' => (string) ($thread['anchorText'] ?? ''),
                'anchorFrom' => $thread['anchorFrom'] ?? null,
                'anchorTo' => $thread['anchorTo'] ?? null,
                'anchorOccurrence' => $thread['anchorOccurrence'] ?? null,
            ];
            foreach (array_slice($messages, 1) as $reply) {
                $out[] = [
                    ...self::docsMessage($path, (string) ($reply['id'] ?? ''), 'reply', (string) $thread['id'], $reply, $reply['author'] ?? []),
                    ...self::DOC_ONLY,
                ];
            }
        }

        return $out;
    }

    /**
     * @param  array<string, mixed>  $message
     * @param  mixed  $author  {id, name}
     * @return array<string, mixed>
     */
    private static function docsMessage(string $path, string $id, string $kind, ?string $parentId, array $message, mixed $author): array
    {
        $author = is_array($author) ? $author : [];
        $username = (string) ($author['id'] ?? '');

        return [
            'id' => $id,
            'subjectType' => self::FILE,
            'subjectId' => $path,
            'kind' => $kind,
            'parentId' => $parentId,
            'author' => ['username' => $username, 'displayName' => (string) ($author['name'] ?? $username)],
            'body' => (string) ($message['body'] ?? ''),
            'mentions' => [],
            'reactions' => [],
            'createdAt' => (string) ($message['createdAt'] ?? ''),
            'editedAt' => null,
            'deletedAt' => null,
            'activity' => null,
        ];
    }
}
