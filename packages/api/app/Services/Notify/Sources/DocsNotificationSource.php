<?php

declare(strict_types=1);

namespace App\Services\Notify\Sources;

use App\Models\CalendarObject;
use App\Models\JmapFileNode;
use App\Models\Notification;
use App\Services\Docs\Conversion\DocsThreadJournalConverter;
use App\Services\Drive\DriveShareAuthorizer;
use App\Services\Notify\DocsThreadActivityNotify;
use App\Services\Notify\NotificationSource;
use App\Services\Notify\ThreadMentionedNotify;
use App\Services\Threads\ThreadAuthorNames;
use App\Services\Threads\ThreadNotifier;
use App\Storage\StorageKeyClass;

/**
 * Docs and Sheets notifications from the file and its comment (#3034, chunk
 * B2). A row keeps the file's node id, the share or the thread and message
 * ids, and the actor's username; the file's name and current path, the
 * comment's text and the actor's name are read when the row is shown, from a
 * file the reader may still view ({@see DriveShareAuthorizer::mayViewMany},
 * one batch for the whole inbox). A file that is gone or in the trash, a
 * share that no longer reaches the reader, or a deleted comment: nothing.
 */
final class DocsNotificationSource implements NotificationSource
{
    /** What a Docs row keeps: ids, the username, the comment's kind. */
    private const REFERENCES = ['actorUsername', 'isReply', 'kind', 'messageId', 'nodeId', 'shareId', 'subjectId', 'threadId'];

    /** Copied text that rows written before chunk B2 carry. */
    private const TEXT_KEYS = ['actor', 'fileName', 'path', 'snippet', 'summary'];

    /** Where a node no longer counts as the file the row is about. */
    private const GONE = [StorageKeyClass::Trash, StorageKeyClass::Hidden, StorageKeyClass::ProjectArchive];

    public function __construct(
        private readonly DriveShareAuthorizer $authorizer,
        private readonly DocsThreadJournalConverter $converter,
    ) {}

    public function kinds(): array
    {
        return [
            'docs.shared',
            'docs.'.DocsThreadActivityNotify::ACTION,
            'docs.'.ThreadMentionedNotify::ACTION,
            'sheets.'.ThreadMentionedNotify::ACTION,
        ];
    }

    public function handles(array $data): bool
    {
        foreach (self::TEXT_KEYS as $key) {
            if (array_key_exists($key, $data)) {
                return false;
            }
        }

        return is_string($data['nodeId'] ?? null) && $data['nodeId'] !== '';
    }

    public function references(array $facts): array
    {
        return array_intersect_key($facts, array_flip(self::REFERENCES));
    }

    public function resolve(string $reader, array $rows): array
    {
        $nodes = $this->visibleNodes($reader, $rows);

        $messageIds = [];
        foreach ($rows as $row) {
            $data = self::dataOf($row);
            if (isset($nodes[(string) $data['nodeId']]) && is_string($data['messageId'] ?? null) && $row->action !== 'shared') {
                $messageIds[] = $data['messageId'];
            }
        }
        $messages = $this->messages(array_values(array_unique($messageIds)));

        $actors = [];
        foreach ($rows as $row) {
            $actors[] = (string) (self::dataOf($row)['actorUsername'] ?? '');
        }
        foreach ($messages as $message) {
            $actors[] = (string) ($message['authorId'] ?? '');
        }
        $names = ThreadAuthorNames::lookup(array_values(array_unique($actors)));

        $out = [];
        foreach ($rows as $row) {
            $out[(string) $row->id] = $this->facts($row, $nodes, $messages, $names);
        }

        return $out;
    }

    /**
     * The live nodes these rows point at that the reader may view, in one
     * query for the nodes and one access batch.
     *
     * @param  list<Notification>  $rows
     * @return array<string, JmapFileNode> by node id
     */
    private function visibleNodes(string $reader, array $rows): array
    {
        $ids = [];
        foreach ($rows as $row) {
            $ids[] = (string) self::dataOf($row)['nodeId'];
        }
        $live = [];
        foreach (JmapFileNode::query()
            ->whereIn('node_id', array_values(array_unique($ids)))
            ->whereNull('deleted_at')
            ->get(['node_id', 'storage_key', 'name']) as $node) {
            if (! in_array(StorageKeyClass::classify((string) $node->storage_key), self::GONE, true)) {
                $live[(string) $node->node_id] = $node;
            }
        }
        $may = $this->authorizer->mayViewMany(
            array_values(array_map(static fn (JmapFileNode $node): string => '/'.$node->storage_key, $live)),
            ['username' => $reader, 'role' => 'user'],
        );

        return array_filter($live, static fn (JmapFileNode $node): bool => $may['/'.$node->storage_key] ?? false);
    }

    /**
     * The comments these rows point at, in one query. A thread message id is
     * unique across every VJOURNAL pool.
     *
     * @param  list<string>  $uids
     * @return array<string, array<string, mixed>> by message id
     */
    private function messages(array $uids): array
    {
        if ($uids === []) {
            return [];
        }
        $messages = [];
        foreach (CalendarObject::query()
            ->whereIn('uid', $uids)
            ->where('componenttype', 'VJOURNAL')
            ->get() as $object) {
            $messages[(string) $object->uid] = $this->converter->fromObject($object);
        }

        return $messages;
    }

    /**
     * The facts the formatters read, as the row stored them before #3034.
     *
     * @param  array<string, JmapFileNode>  $nodes
     * @param  array<string, array<string, mixed>>  $messages
     * @param  array<string, string>  $names
     * @return array<string, mixed>|null
     */
    private function facts(Notification $row, array $nodes, array $messages, array $names): ?array
    {
        $data = self::dataOf($row);
        $node = $nodes[(string) $data['nodeId']] ?? null;
        if ($node === null) {
            return null;
        }
        $path = '/'.$node->storage_key;
        $fileName = trim((string) $node->name);
        if ($fileName === '') {
            $fileName = basename($path);
        }
        if ($row->action === 'shared') {
            return [...$data, 'actor' => $this->actor((string) ($data['actorUsername'] ?? ''), $names), 'path' => $path, 'fileName' => $fileName];
        }

        $message = $messages[(string) ($data['messageId'] ?? '')] ?? null;
        if ($message === null) {
            return null;
        }
        $author = strtolower(trim((string) ($message['authorId'] ?? '')));
        if ($author === '') {
            $author = (string) ($data['actorUsername'] ?? '');
        }
        $snippet = mb_substr(trim((string) ($message['body'] ?? '')), 0, ThreadNotifier::SNIPPET_MAX);
        $facts = [
            ...$data,
            'actor' => $this->actor($author, $names),
            'actorUsername' => $author,
            'path' => $path,
            'snippet' => $snippet === '' ? null : $snippet,
        ];

        return $row->action === ThreadMentionedNotify::ACTION
            ? [...$facts, 'summary' => $fileName]
            : [...$facts, 'fileName' => $fileName];
    }

    /**
     * @param  array<string, string>  $names
     */
    private function actor(string $username, array $names): string
    {
        return $username === '' ? 'Someone' : ($names[$username] ?? $username);
    }

    /**
     * @return array<string, mixed>
     */
    private static function dataOf(Notification $row): array
    {
        return is_array($row->data) ? $row->data : [];
    }
}
