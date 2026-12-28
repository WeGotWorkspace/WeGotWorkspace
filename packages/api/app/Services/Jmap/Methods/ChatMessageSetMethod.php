<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;
use App\Http\Requests\Api\V1\ChatMessageCreateRequest;
use App\Http\Requests\Api\V1\ChatMessagePatchRequest;
use App\Http\Requests\Api\V1\ChatReactionToggleRequest;
use App\Services\Chat\ChatAttachmentsService;
use App\Services\Chat\ChatChannelRepository;
use App\Services\Chat\ChatMessageRepository;
use App\Services\Chat\Conversion\ChatMessageJournalConverter;
use App\Services\Jmap\JmapAccountStateCodec;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapPayloadValidator;
use App\Services\Jmap\Methods\Concerns\AppliesChargedSetEntries;
use App\Services\Jmap\Methods\Concerns\ValidatesSetArguments;

/**
 * ChatMessage/set over ChatMessageRepository: the writes of
 * `POST /chat/channels/{id}/messages`, `PATCH|DELETE /chat/messages/{id}`,
 * `POST /chat/messages/{id}/reactions` and `POST /chat/channels/{id}/images`,
 * with the same rules and the same repository checks (membership, read-only
 * channels, externals, Projects, author-only edit and delete).
 *
 * - create: the REST create body plus `channelId`. `id` is the client ULID,
 *   so a replay answers the existing message. An attachment is either
 *   `{blobId, name}` (the caller's own upload, stored in the channel's image
 *   folder here) or `{nodeId, name}` (already stored).
 * - update: `body` edits; `toggleReaction: "<emoji>"` toggles the caller's
 *   reaction. Reactions merge as a toggle under a row lock (the repository's
 *   contract), so it stays an action rather than a patch of the list.
 * - destroy: the author's tombstone (the id keeps answering /get, deleted).
 *
 * created and updated carry the whole message, as REST answered it. Every
 * write goes through the calendar backend, so the channel token moves and
 * ChatMessage and ChatChannel push exactly as the REST writes did.
 */
final class ChatMessageSetMethod implements JmapMethodInterface
{
    use AppliesChargedSetEntries;
    use ValidatesSetArguments;

    private const UPDATE_PROPERTIES = ['body', 'toggleReaction'];

    public function __construct(
        private readonly ChatChannelRepository $channels,
        private readonly ChatMessageRepository $messages,
        private readonly ChatAttachmentsService $attachments,
    ) {}

    public static function name(): string
    {
        return 'ChatMessage/set';
    }

    public static function capability(): string
    {
        return JmapCapabilities::CHAT;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $oldState = JmapAccountStateCodec::compose($this->channels->channelSyncTokens($username));
        $this->guardIfInState($args, $oldState);
        [$create, $update, $destroy] = $this->setOperations($args);
        $this->resetChargedEntries();

        $created = [];
        $notCreated = [];
        foreach ($create as $creationId => $payload) {
            [$message, $error] = is_array($payload)
                ? $this->applyCharged($username, fn (): array => $this->create($username, $payload))
                : [null, self::entryMustBeObject('ChatMessage create')];
            if ($error !== null) {
                $notCreated[(string) $creationId] = $error;
            } else {
                $created[(string) $creationId] = $message;
            }
        }

        $updated = [];
        $notUpdated = [];
        foreach ($update as $messageId => $patch) {
            [$message, $error] = is_array($patch)
                ? $this->applyCharged($username, fn (): array => $this->update($username, (string) $messageId, $patch))
                : [null, self::entryMustBeObject('ChatMessage update')];
            if ($error !== null) {
                $notUpdated[(string) $messageId] = $error;
            } else {
                $updated[(string) $messageId] = $message;
            }
        }

        $destroyed = [];
        $notDestroyed = [];
        foreach ($destroy as $messageId) {
            if (! is_string($messageId) || $messageId === '') {
                continue;
            }
            [, $error] = $this->applyCharged($username, fn (): array => $this->messages->delete($username, $messageId));
            if ($error !== null) {
                $notDestroyed[$messageId] = $error;
            } else {
                $destroyed[] = $messageId;
            }
        }

        return [
            'accountId' => $username,
            'oldState' => $oldState,
            'newState' => JmapAccountStateCodec::compose($this->channels->channelSyncTokens($username)),
            'created' => $created,
            'updated' => $updated,
            'destroyed' => $destroyed,
            'notCreated' => $notCreated,
            'notUpdated' => $notUpdated,
            'notDestroyed' => $notDestroyed,
        ];
    }

    /**
     * @param  array<mixed>  $payload
     * @return array<string, mixed>
     */
    private function create(string $username, array $payload): array
    {
        $channelId = $payload['channelId'] ?? null;
        if (! is_string($channelId) || $channelId === '') {
            throw new ApiHttpException(400, 'channelId is required.', 'invalidProperties', ['channelId']);
        }
        unset($payload['channelId']);
        $validated = JmapPayloadValidator::validate($payload, self::createRules());

        // A replay of a stored message answers it without storing its images again.
        $replay = $this->existingMessage($username, $channelId, (string) $validated['id']);
        if ($replay !== null) {
            return $replay;
        }

        $refs = [];
        foreach ($validated['attachments'] ?? [] as $entry) {
            $refs[] = $this->attachmentRef($username, $channelId, is_array($entry) ? $entry : []);
        }
        unset($validated['attachments']);
        $repositoryPayload = (new ChatMessageCreateRequest)->payloadFrom($validated);
        if ($refs !== []) {
            $repositoryPayload['attachments'] = $refs;
        }

        return $this->messages->create($username, $channelId, $repositoryPayload)['message'];
    }

    /**
     * The REST create rules, with an attachment given as an upload (`blobId`)
     * or as an image already stored (`nodeId`).
     *
     * @return array<string, mixed>
     */
    private static function createRules(): array
    {
        $rules = (new ChatMessageCreateRequest)->rules();
        $rules['attachments.*'] = ['array:nodeId,blobId,name'];
        $rules['attachments.*.nodeId'] = ['required_without:attachments.*.blobId', 'prohibits:attachments.*.blobId', 'string', 'max:64'];
        // The blobId rule of ChatImageCreateRequest, minus `required`.
        $rules['attachments.*.blobId'] = ['required_without:attachments.*.nodeId', 'string', 'max:255'];

        return $rules;
    }

    /**
     * @param  array<mixed>  $entry
     * @return array{nodeId: string, name?: string}
     */
    private function attachmentRef(string $username, string $channelId, array $entry): array
    {
        $name = is_string($entry['name'] ?? null) ? $entry['name'] : null;
        if (is_string($entry['blobId'] ?? null)) {
            $stored = $this->attachments->storeImage($username, $channelId, $entry['blobId'], $name);

            return ['nodeId' => $stored['nodeId'], 'name' => $stored['name']];
        }
        $ref = ['nodeId' => (string) ($entry['nodeId'] ?? '')];
        if ($name !== null) {
            $ref['name'] = $name;
        }

        return $ref;
    }

    /**
     * @return array<string, mixed>|null
     */
    private function existingMessage(string $username, string $channelId, string $id): ?array
    {
        $found = $this->messages->getByIds($username, [ChatMessageJournalConverter::normalizeUlid($id)])['list'];
        $message = $found[0] ?? null;

        return is_array($message) && ($message['channelId'] ?? null) === $channelId ? $message : null;
    }

    /**
     * @param  array<mixed>  $patch
     * @return array<string, mixed>
     */
    private function update(string $username, string $messageId, array $patch): array
    {
        JmapPayloadValidator::assertOnly($patch, self::UPDATE_PROPERTIES);
        if ($patch === []) {
            throw new ApiHttpException(400, 'Nothing to update.', 'invalidProperties', []);
        }
        $message = null;
        if (array_key_exists('body', $patch)) {
            $body = JmapPayloadValidator::validate(['body' => $patch['body']], (new ChatMessagePatchRequest)->rules());
            $message = $this->messages->edit($username, $messageId, (string) $body['body']);
        }
        if (array_key_exists('toggleReaction', $patch)) {
            try {
                $emoji = JmapPayloadValidator::validate(['emoji' => $patch['toggleReaction']], (new ChatReactionToggleRequest)->rules());
            } catch (ApiHttpException $e) {
                throw new ApiHttpException(400, $e->getMessage(), 'invalidProperties', ['toggleReaction']);
            }
            $message = $this->messages->toggleReaction($username, $messageId, (string) $emoji['emoji']);
        }

        return $message ?? [];
    }
}
