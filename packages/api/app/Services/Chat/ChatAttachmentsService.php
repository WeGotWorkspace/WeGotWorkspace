<?php

declare(strict_types=1);

namespace App\Services\Chat;

use App\Exceptions\ApiHttpException;
use App\Services\Calendars\CalendarCollectionAccess;
use App\Services\Jmap\Blobs\JmapBlobLimits;
use App\Services\Jmap\Blobs\JmapBlobService;
use App\Services\Jmap\FileNodes\FileNodeBlobAttacher;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Services\Jmap\FileNodes\FileNodeSetError;
use App\Services\Versions\WriteActor;
use App\Services\Versions\WriteKind;
use App\Storage\WgwStorage;
use Illuminate\Support\Str;

/**
 * POST /chat/channels/{channelId}/images (#2495): copies the caller's own
 * uploaded blob into the channel's hidden folder. The uploader may lack Drive
 * write rights on the owner prefix (a DM peer, a channel sharee), so the
 * server writes here, after a content sniff. Mirrors
 * DocAttachmentsService::storeImageForDoc: temp key, index, rename to
 * `{nodeId}.{ext}`.
 */
final class ChatAttachmentsService
{
    private const SNIFF_BYTES = 4096;

    /** @var array<string, string> sniffed media type => stored extension */
    private const EXTENSIONS = [
        'image/png' => 'png',
        'image/jpeg' => 'jpg',
        'image/gif' => 'gif',
        'image/webp' => 'webp',
    ];

    public function __construct(
        private readonly ChatChannelRepository $channels,
        private readonly CalendarCollectionAccess $collectionAccess,
        private readonly ChatAttachmentFolders $folders,
        private readonly JmapBlobService $blobs,
        private readonly FileNodeBlobAttacher $attacher,
        private readonly FileNodeIndexService $index,
        private readonly WgwStorage $storage,
    ) {}

    /**
     * @return array{nodeId: string, name: string, type: string, size: int}
     */
    public function storeImage(string $username, string $channelId, string $blobId, ?string $name): array
    {
        $instance = $this->channels->findAccessibleChannel($username, $channelId);
        if ($instance === null) {
            throw new ApiHttpException(404, 'Channel not found.', 'not_found');
        }
        $this->collectionAccess->assertCollectionWritable($instance, 'This channel is read-only.');

        // Only the caller's own uploads: find() is scoped to the account.
        $row = $this->blobs->find($username, $blobId);
        if ($row === null) {
            throw new ApiHttpException(400, 'Unknown blobId.', 'invalidProperties', ['blobId']);
        }
        // One copy step, never a resumable multi-call attach.
        if ($row->size_bytes > JmapBlobLimits::stepBudgetBytes()) {
            throw new ApiHttpException(400, 'The image is too large.', 'invalidProperties', ['blobId']);
        }
        $type = $this->sniff($username, $blobId);
        $ext = self::EXTENSIONS[$type] ?? null;
        if ($ext === null) {
            throw new ApiHttpException(400, 'Only PNG, JPEG, GIF or WebP images can be attached.', 'invalidProperties', ['blobId']);
        }

        $folder = $this->folders->ensureFolder($instance);
        $tmpKey = (string) $folder->storage_key.'/upload-'.Str::uuid()->toString().'.'.$ext;
        try {
            $written = $this->attacher->attach($username, $blobId, $tmpKey, false, null);
        } catch (FileNodeSetError $e) {
            throw $this->attachError($e);
        }
        $node = $this->index->recordContentWrite($tmpKey, $written['sha256'], WriteActor::fromUsername($username), WriteKind::Binary);
        if ($node === null) {
            $this->storage->files()->delete($tmpKey);
            throw new ApiHttpException(500, 'Could not index the chat image.', 'server_error');
        }
        $finalKey = (string) $folder->storage_key.'/'.$node->node_id.'.'.$ext;
        if (! $this->storage->files()->move($tmpKey, $finalKey)) {
            throw new ApiHttpException(500, 'Could not store the chat image.', 'server_error');
        }
        $node = $this->index->recordMove($tmpKey, $finalKey) ?? $node;

        return [
            'nodeId' => (string) $node->node_id,
            'name' => ChatAttachmentFolders::sanitizeName($name, $ext),
            'type' => $type,
            'size' => $written['size'],
        ];
    }

    private function sniff(string $username, string $blobId): string
    {
        $stream = $this->blobs->openStream($username, $blobId);
        if ($stream === null) {
            throw new ApiHttpException(400, 'Unknown blobId.', 'invalidProperties', ['blobId']);
        }
        try {
            $head = fread($stream, self::SNIFF_BYTES);
        } finally {
            fclose($stream);
        }
        if (! is_string($head) || $head === '') {
            return '';
        }
        $type = (new \finfo(FILEINFO_MIME_TYPE))->buffer($head);

        return is_string($type) ? strtolower($type) : '';
    }

    private function attachError(FileNodeSetError $e): ApiHttpException
    {
        $type = (string) ($e->shape['type'] ?? '');

        return match ($type) {
            'overQuota' => new ApiHttpException(507, 'The server has no space left for this image.', 'insufficient_storage'),
            'invalidProperties' => new ApiHttpException(400, 'Unknown blobId.', 'invalidProperties', ['blobId']),
            default => new ApiHttpException(500, 'Could not store the chat image.', 'server_error'),
        };
    }
}
