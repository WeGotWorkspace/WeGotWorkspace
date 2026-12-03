<?php

declare(strict_types=1);

namespace App\Services\Chat;

use App\Exceptions\ApiHttpException;
use App\Models\CalendarInstance;
use App\Models\JmapFileNode;
use App\Services\Drive\ChatAttachmentPaths;
use App\Services\Drive\DocAttachmentPaths;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Services\Versions\WriteKind;
use App\Storage\WgwStorage;
use Illuminate\Support\Facades\Log;
use Sabre\DAV\Sharing\Plugin as SharingPlugin;

/**
 * The hidden image folder of one chat channel (#2495):
 * `{owner prefix}/.attachments/{channelId}/{nodeId}.{ext}`.
 *
 * Owner prefix = the channel collection owner's Drive root. Cleanup is best
 * effort: a failed delete or relocate never fails the chat write.
 */
final class ChatAttachmentFolders
{
    /** @var array<string, string> extension => media type */
    public const TYPES = [
        'png' => 'image/png',
        'jpg' => 'image/jpeg',
        'gif' => 'image/gif',
        'webp' => 'image/webp',
    ];

    public function __construct(
        private readonly WgwStorage $storage,
        private readonly FileNodeIndexService $index,
    ) {}

    public function ownerPrincipalUri(CalendarInstance $instance): string
    {
        $owner = CalendarInstance::query()
            ->where('calendarid', (int) $instance->calendarid)
            ->where('access', SharingPlugin::ACCESS_SHAREDOWNER)
            ->value('principaluri');

        return is_string($owner) && $owner !== '' ? $owner : (string) $instance->principaluri;
    }

    public function folderKey(CalendarInstance $instance): ?string
    {
        $prefix = ChatAttachmentPaths::prefixForPrincipalUri($this->ownerPrincipalUri($instance));

        return $prefix === null ? null : ChatAttachmentPaths::folderKey($prefix, (string) $instance->uri);
    }

    public function ensureFolder(CalendarInstance $instance): JmapFileNode
    {
        $folderKey = $this->folderKey($instance);
        if ($folderKey === null) {
            throw new \RuntimeException('Chat channel has no drive owner prefix.');
        }
        $disk = $this->storage->files();
        foreach ([dirname($folderKey), $folderKey] as $key) {
            if (! $disk->directoryExists($key)) {
                $disk->makeDirectory($key);
            }
            if ($this->index->liveByKey($key) === null) {
                $this->index->recordCreate($key, null, null, WriteKind::Create);
            }
        }
        $folder = $this->index->liveByKey($folderKey);
        if ($folder === null) {
            throw new \RuntimeException('Could not index the chat attachments folder.');
        }

        return $folder;
    }

    /**
     * Every ref must be a live image file directly inside this channel's
     * folder; anything else is `400 invalidProperties ["attachments"]`.
     *
     * @param  list<array{nodeId: string, name?: string}>  $refs
     * @return list<array{nodeId: string, name: string, type: string, size: int}>
     */
    public function resolve(CalendarInstance $instance, array $refs): array
    {
        $folderKey = $this->folderKey($instance);
        $attachments = [];
        foreach ($refs as $ref) {
            $node = $folderKey === null ? null : $this->index->liveByNodeId($ref['nodeId']);
            $ext = $node === null ? '' : strtolower(pathinfo((string) $node->name, PATHINFO_EXTENSION));
            if ($node === null || $node->is_dir || dirname((string) $node->storage_key) !== $folderKey || ! isset(self::TYPES[$ext])) {
                throw new ApiHttpException(400, 'attachments must reference images uploaded to this channel.', 'invalidProperties', ['attachments']);
            }
            $attachments[] = [
                'nodeId' => (string) $node->node_id,
                'name' => self::sanitizeName($ref['name'] ?? null, $ext),
                'type' => self::TYPES[$ext],
                'size' => max(0, (int) ($node->size_bytes ?? $this->storage->files()->fileSize((string) $node->storage_key))),
            ];
        }

        return $attachments;
    }

    /**
     * Path separators and control characters stripped, at most 255 bytes;
     * `image.{ext}` when nothing is left.
     */
    public static function sanitizeName(?string $name, string $ext): string
    {
        $clean = trim((string) preg_replace('/[\/\\\\\p{Cc}\p{Cf}"]+/u', '', (string) $name));
        if (! mb_check_encoding($clean, 'UTF-8')) {
            $clean = '';
        }
        $clean = mb_strcut($clean, 0, 255, 'UTF-8');

        return $clean !== '' ? $clean : 'image.'.$ext;
    }

    /**
     * @param  list<string>  $nodeIds
     */
    public function deleteFilesBestEffort(CalendarInstance $instance, array $nodeIds): void
    {
        $folderKey = $this->folderKey($instance);
        foreach ($nodeIds as $nodeId) {
            try {
                $node = $this->index->liveByNodeId($nodeId);
                if ($node === null || $node->is_dir || dirname((string) $node->storage_key) !== $folderKey) {
                    continue;
                }
                $key = (string) $node->storage_key;
                if ($this->storage->files()->fileExists($key)) {
                    $this->storage->files()->delete($key);
                }
                $this->index->recordDelete($key);
            } catch (\Throwable $e) {
                $this->logFailure('delete_file', (string) $instance->uri, $e, ['nodeId' => $nodeId]);
            }
        }
    }

    /**
     * Channel delete: drop the whole folder. Call before the collection goes,
     * while its owner row still exists.
     */
    public function destroyForChannelBestEffort(CalendarInstance $instance): void
    {
        try {
            $folderKey = $this->folderKey($instance);
            if ($folderKey === null) {
                return;
            }
            if ($this->storage->files()->directoryExists($folderKey)) {
                $this->storage->files()->deleteDirectory($folderKey);
            }
            $this->index->recordDelete($folderKey);
        } catch (\Throwable $e) {
            $this->logFailure('destroy', (string) $instance->uri, $e);
        }
    }

    /**
     * Owner transfer (personal ↔ Team): the folder follows the collection owner.
     */
    public function relocateBestEffort(string $channelId, string $fromPrincipalUri, string $toPrincipalUri): void
    {
        try {
            $fromPrefix = ChatAttachmentPaths::prefixForPrincipalUri($fromPrincipalUri);
            $toPrefix = ChatAttachmentPaths::prefixForPrincipalUri($toPrincipalUri);
            if ($fromPrefix === null || $toPrefix === null || $fromPrefix === $toPrefix) {
                return;
            }
            $from = ChatAttachmentPaths::folderKey($fromPrefix, $channelId);
            $to = ChatAttachmentPaths::folderKey($toPrefix, $channelId);
            $disk = $this->storage->files();
            if (! $disk->directoryExists($from) || $disk->directoryExists($to)) {
                return;
            }
            $toRoot = DocAttachmentPaths::attachmentsRootKey($toPrefix);
            if (! $disk->directoryExists($toRoot)) {
                $disk->makeDirectory($toRoot);
            }
            if ($this->index->liveByKey($toRoot) === null) {
                $this->index->recordCreate($toRoot, null, null, WriteKind::Create);
            }
            if (! $disk->move($from, $to)) {
                throw new \RuntimeException('Could not move the chat attachments folder.');
            }
            $this->index->recordMove($from, $to);
        } catch (\Throwable $e) {
            $this->logFailure('relocate', $channelId, $e, ['from' => $fromPrincipalUri, 'to' => $toPrincipalUri]);
        }
    }

    /**
     * @param  array<string, mixed>  $context
     */
    private function logFailure(string $op, string $channelId, \Throwable $e, array $context = []): void
    {
        Log::error('chat_attachments_sidecar_failed', [
            'op' => $op,
            'channelId' => $channelId,
            ...$context,
            'error' => $e->getMessage(),
        ]);
    }
}
