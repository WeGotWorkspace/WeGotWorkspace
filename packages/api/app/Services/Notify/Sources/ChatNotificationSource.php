<?php

declare(strict_types=1);

namespace App\Services\Notify\Sources;

use App\Models\CalendarInstance;
use App\Models\CalendarObject;
use App\Services\Chat\ChatChannelRepository;
use App\Services\Chat\ChatMessagePostedNotify;
use App\Services\Chat\Conversion\ChatMessageJournalConverter;
use App\Services\Notify\ChatMentionedNotify;
use App\Services\Notify\NotificationSource;
use App\Services\Threads\ThreadAuthorNames;

/**
 * Chat notifications from their message (#3034, chunk B1). A row keeps the
 * channel and message ids, the author's username and the attachment counts;
 * the author's name, the channel's name and the message text are read when
 * the row is shown, from a channel the reader can still open. A deleted
 * message, or a channel the reader left, resolves to nothing.
 */
final class ChatNotificationSource implements NotificationSource
{
    /** What a chat row keeps: ids, usernames, the channel kind, counts. */
    private const REFERENCES = [
        'actorUsername',
        'attachmentCount',
        'channelKind',
        'channelScope',
        'channelUri',
        'fileCount',
        'isDm',
        'mentions',
        'messageId',
    ];

    /** Copied text that rows written before chunk B1 carry. */
    private const TEXT_KEYS = ['actor', 'channelName', 'snippet'];

    public function __construct(
        private readonly ChatChannelRepository $channels,
        private readonly ChatMessageJournalConverter $converter,
    ) {}

    public function kinds(): array
    {
        return ['chat.message_posted', 'chat.'.ChatMentionedNotify::ACTION];
    }

    public function handles(array $data): bool
    {
        foreach (self::TEXT_KEYS as $key) {
            if (array_key_exists($key, $data)) {
                return false;
            }
        }

        return is_string($data['messageId'] ?? null) && is_string($data['channelUri'] ?? null);
    }

    public function references(array $facts): array
    {
        return array_intersect_key($facts, array_flip(self::REFERENCES));
    }

    public function resolve(string $reader, array $rows): array
    {
        /** @var array<string, CalendarInstance> $channels by channel uri */
        $channels = [];
        foreach ($this->channels->accessibleChatInstances($reader) as $instance) {
            $channels[(string) $instance->uri] = $instance;
        }

        /** @var array<int, list<string>> $uidsByCalendar */
        $uidsByCalendar = [];
        foreach ($rows as $row) {
            $data = is_array($row->data) ? $row->data : [];
            $channel = $channels[(string) ($data['channelUri'] ?? '')] ?? null;
            if ($channel !== null) {
                $uidsByCalendar[(int) $channel->calendarid][] = (string) $data['messageId'];
            }
        }

        $messages = $this->messages($uidsByCalendar, $channels);
        $names = ThreadAuthorNames::lookup(array_values(array_unique(array_map(
            static fn (array $message): string => (string) ($message['authorId'] ?? ''),
            $messages,
        ))));

        $out = [];
        foreach ($rows as $row) {
            $data = is_array($row->data) ? $row->data : [];
            $channel = $channels[(string) ($data['channelUri'] ?? '')] ?? null;
            $message = $channel === null
                ? null
                : ($messages[(int) $channel->calendarid.' '.(string) $data['messageId']] ?? null);
            if ($channel === null || $message === null || ($message['deletedAt'] ?? null) !== null) {
                $out[(string) $row->id] = null;

                continue;
            }
            $out[(string) $row->id] = $this->facts($data, $channel, $message, $names);
        }

        return $out;
    }

    /**
     * The live messages these rows point at, in one query.
     *
     * @param  array<int, list<string>>  $uidsByCalendar
     * @param  array<string, CalendarInstance>  $channels
     * @return array<string, array<string, mixed>> by "calendar id uid"
     */
    private function messages(array $uidsByCalendar, array $channels): array
    {
        if ($uidsByCalendar === []) {
            return [];
        }
        $uris = [];
        foreach ($channels as $instance) {
            $uris[(int) $instance->calendarid] = (string) $instance->uri;
        }
        $objects = CalendarObject::query()
            ->whereIn('calendarid', array_keys($uidsByCalendar))
            ->whereIn('uid', array_values(array_unique(array_merge(...array_values($uidsByCalendar)))))
            ->where('componenttype', 'VJOURNAL')
            ->get();

        $messages = [];
        foreach ($objects as $object) {
            $calendarId = (int) $object->calendarid;
            $messages[$calendarId.' '.(string) $object->uid] = $this->converter->fromObject($object, $uris[$calendarId] ?? '');
        }

        return $messages;
    }

    /**
     * The facts the formatters read, as the row stored them before #3034.
     *
     * @param  array<string, mixed>  $data
     * @param  array<string, mixed>  $message
     * @param  array<string, string>  $names
     * @return array<string, mixed>
     */
    private function facts(array $data, CalendarInstance $channel, array $message, array $names): array
    {
        $author = (string) ($message['authorId'] ?? ($data['actorUsername'] ?? ''));
        $snippet = mb_substr(trim((string) ($message['body'] ?? '')), 0, ChatMessagePostedNotify::PREVIEW_MAX);
        if ($snippet === '') {
            $snippet = ChatMessagePostedNotify::emptyBodySnippet(
                (int) ($data['attachmentCount'] ?? 0),
                (int) ($data['fileCount'] ?? 0),
            );
        }

        return [
            ...$data,
            'actor' => $names[$author] ?? $author,
            'actorUsername' => $author,
            'channelName' => trim((string) ($channel->displayname ?? '')),
            'snippet' => $snippet,
        ];
    }
}
