<?php

declare(strict_types=1);

namespace Tests\Support;

use App\Models\JmapFileNode;
use App\Storage\WgwStorage;
use Illuminate\Contracts\Filesystem\Filesystem;
use Illuminate\Support\Str;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;

/**
 * Chat images (#2495): channels, uploads and image messages over REST.
 * Needs InteractsWithFileNodeJmap for blob uploads.
 */
trait InteractsWithChatImages
{
    /** 1x1 transparent PNG. */
    protected static function pngBytes(): string
    {
        return (string) base64_decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=');
    }

    /** @var array<string, string> */
    private array $chatTokens = [];

    /**
     * @param  array<string, array<string, bool>|null>  $shareWith
     */
    private function personalChannel(string $owner, array $shareWith = [], string $name = 'General'): string
    {
        $channelId = (string) $this->asUser($owner)->postJson('/api/v1/chat/channels', [
            'name' => $name, 'kind' => 'channel',
        ])->assertCreated()->json('id');
        if ($shareWith !== []) {
            $this->asUser($owner)->patchJson('/api/v1/chat/channels/'.$channelId, ['shareWith' => $shareWith])->assertOk();
        }

        return $channelId;
    }

    /** @return TestResponse<Response> */
    private function uploadImage(string $username, string $channelId, string $bytes, ?string $name, string $type = 'application/octet-stream'): TestResponse
    {
        $payload = ['blobId' => $this->uploadBlob($username, $bytes, $type)];
        if ($name !== null) {
            $payload['name'] = $name;
        }

        return $this->asUser($username)->postJson($this->imagesPath($channelId), $payload);
    }

    private function uploadBlob(string $username, string $bytes, string $type = 'application/octet-stream'): string
    {
        $blobId = $this->uploadFileNodeBlob($bytes, $username, $this->token($username), $type);
        $this->assertNotSame('', $blobId);

        return $blobId;
    }

    /**
     * @param  list<string>  $nodeIds
     */
    private function postWithImages(string $username, string $channelId, array $nodeIds): string
    {
        $id = (string) Str::ulid();
        $this->asUser($username)->postJson($this->messagesPath($channelId), [
            'id' => $id,
            'body' => '',
            'attachments' => array_map(static fn (string $nodeId): array => ['nodeId' => $nodeId], $nodeIds),
        ])->assertCreated();

        return $id;
    }

    private function node(string $nodeId): ?JmapFileNode
    {
        return JmapFileNode::query()->where('node_id', $nodeId)->whereNull('deleted_at')->first();
    }

    private function files(): Filesystem
    {
        return app(WgwStorage::class)->files();
    }

    private function imagesPath(string $channelId): string
    {
        return '/api/v1/chat/channels/'.$channelId.'/images';
    }

    private function messagesPath(string $channelId): string
    {
        return '/api/v1/chat/channels/'.$channelId.'/messages';
    }

    private function token(string $username): string
    {
        return $this->chatTokens[$username] ??= $this->issueBearerTokenFor($username);
    }

    private function asUser(string $username): static
    {
        return $this->withBearer($this->token($username));
    }
}
