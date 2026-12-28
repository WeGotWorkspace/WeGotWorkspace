<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;
use App\Http\Requests\Api\V1\ChatChannelCreateRequest;
use App\Http\Requests\Api\V1\ChatChannelPatchRequest;
use App\Http\Requests\Api\V1\ChatDmOpenRequest;
use App\Http\Requests\Api\V1\ChatReadMarkerPutRequest;
use App\Models\ChatChannelMeta;
use App\Services\Chat\ChatChannelRepository;
use App\Services\Chat\ChatMessageRepository;
use App\Services\Jmap\JmapAccountStateCodec;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapPayloadValidator;
use App\Services\Jmap\Methods\Concerns\AppliesChargedSetEntries;
use App\Services\Jmap\Methods\Concerns\ValidatesSetArguments;
use App\Services\Notify\NotificationInboxService;

/**
 * ChatChannel/set over ChatChannelRepository: the writes of
 * `POST|PATCH|DELETE /chat/channels`, `POST /chat/dms` and
 * `PUT /chat/channels/{id}/read-marker`, with the same rules and the same
 * repository checks (sharees, Team default channels, DMs, externals,
 * Project collaborators).
 *
 * - create `kind: "dm"` with `principal` finds or creates the DM with that
 *   person (an existing DM answers as created, like REST's 200). Any other
 *   kind is the REST channel create.
 * - update: `name`, `color`, `topic`, `groupSlug`, `shareWith` as REST
 *   PATCH; `readMarker: {lastReadTs, lastReadUid, notificationIds?}` moves the
 *   caller's read marker and marks those inbox rows read, as the REST
 *   read-marker PUT did (#2986). A read marker is the caller's own, so it is
 *   allowed on DMs and Team default channels and moves no channel token.
 * - destroy: delete, or a sharee's dismiss.
 *
 * created and updated carry the whole channel, as REST answered it.
 */
final class ChatChannelSetMethod implements JmapMethodInterface
{
    use AppliesChargedSetEntries;
    use ValidatesSetArguments;

    private const PATCH_PROPERTIES = ['name', 'color', 'topic', 'groupSlug', 'shareWith'];

    public function __construct(
        private readonly ChatChannelRepository $channels,
        private readonly ChatMessageRepository $messages,
        private readonly NotificationInboxService $inbox,
    ) {}

    public static function name(): string
    {
        return 'ChatChannel/set';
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
            [$channel, $error] = is_array($payload)
                ? $this->applyCharged($username, fn (): array => $this->create($username, $payload))
                : [null, self::entryMustBeObject('ChatChannel create')];
            if ($error !== null) {
                $notCreated[(string) $creationId] = $error;
            } else {
                $created[(string) $creationId] = $channel;
            }
        }

        $updated = [];
        $notUpdated = [];
        foreach ($update as $channelId => $patch) {
            [$channel, $error] = is_array($patch)
                ? $this->applyCharged($username, fn (): array => $this->update($username, (string) $channelId, $patch))
                : [null, self::entryMustBeObject('ChatChannel update')];
            if ($error !== null) {
                $notUpdated[(string) $channelId] = $error;
            } else {
                $updated[(string) $channelId] = $channel;
            }
        }

        $destroyed = [];
        $notDestroyed = [];
        foreach ($destroy as $channelId) {
            if (! is_string($channelId) || $channelId === '') {
                continue;
            }
            [, $error] = $this->applyCharged($username, fn (): array => $this->channels->delete($username, $channelId));
            if ($error !== null) {
                $notDestroyed[$channelId] = $error;
            } else {
                $destroyed[] = $channelId;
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
        if (($payload['kind'] ?? null) === ChatChannelMeta::KIND_DM) {
            JmapPayloadValidator::assertOnly($payload, ['kind', 'principal']);
            $validated = JmapPayloadValidator::validate($payload, (new ChatDmOpenRequest)->rules());

            return $this->channels->openDm($username, (string) $validated['principal']);
        }

        return $this->channels->create(
            $username,
            JmapPayloadValidator::validate($payload, (new ChatChannelCreateRequest)->rules()),
        );
    }

    /**
     * @param  array<mixed>  $patch
     * @return array<string, mixed>
     */
    private function update(string $username, string $channelId, array $patch): array
    {
        JmapPayloadValidator::assertOnly($patch, [...self::PATCH_PROPERTIES, 'readMarker']);
        $marker = $patch['readMarker'] ?? null;
        unset($patch['readMarker']);
        if ($patch !== []) {
            $this->channels->update(
                $username,
                $channelId,
                JmapPayloadValidator::validate($patch, (new ChatChannelPatchRequest)->rules()),
            );
        }
        if ($marker !== null) {
            $this->putReadMarker($username, $channelId, $marker);
        }

        return $this->channels->show($username, $channelId);
    }

    private function putReadMarker(string $username, string $channelId, mixed $marker): void
    {
        if (! is_array($marker)) {
            throw new ApiHttpException(400, 'readMarker must be an object.', 'invalidProperties', ['readMarker']);
        }
        try {
            $validated = JmapPayloadValidator::validate($marker, (new ChatReadMarkerPutRequest)->rules());
        } catch (ApiHttpException $e) {
            throw new ApiHttpException(400, $e->getMessage(), 'invalidProperties', ['readMarker']);
        }

        $this->messages->putReadMarker(
            $username,
            $channelId,
            (string) $validated['lastReadTs'],
            (string) $validated['lastReadUid'],
        );
        $ids = array_values(array_map('strval', $validated['notificationIds'] ?? []));
        if ($ids !== []) {
            $this->inbox->ackMany($username, $ids);
        }
    }
}
