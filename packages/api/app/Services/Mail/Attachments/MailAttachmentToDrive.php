<?php

declare(strict_types=1);

namespace App\Services\Mail\Attachments;

use App\Models\MailAccount;
use App\Services\Jmap\Blobs\BlobTooLargeException;
use App\Services\Jmap\Blobs\FreeSpaceSource;
use App\Services\Jmap\Blobs\JmapBlobService;
use App\Services\Jmap\Blobs\StorageFullException;
use App\Services\Jmap\FileNodes\FileNodeAccountSupport;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Services\Jmap\FileNodes\FileNodeSetService;
use App\Services\Jmap\JmapMethodException;
use App\Services\Mail\Jmap\MailBlobResolver;
use App\Storage\WgwStorage;

/**
 * An attachment of a message saved in Drive (#401), on the server: the part is read from IMAP
 * and stored as the user's blob, then created as a file through FileNode/set, so Drive's quota,
 * name ("report (1).pdf") and version rules hold. Nothing goes through the browser.
 *
 * A mailbox saves only into its owner's Drive: the personal mailbox into the user's own tree,
 * a Team mailbox into that Team's tree, so a Team attachment never lands elsewhere by
 * accident. Without a folder it goes to "Mail attachments" at the top of that tree, made on
 * first use.
 */
final class MailAttachmentToDrive
{
    public const DEFAULT_FOLDER = 'Mail attachments';

    public function __construct(
        private readonly MailBlobResolver $blobs,
        private readonly JmapBlobService $store,
        private readonly FileNodeSetService $nodes,
        private readonly FileNodeAccountSupport $accounts,
        private readonly FileNodeIndexService $index,
        private readonly FreeSpaceSource $freeSpace,
        private readonly WgwStorage $storage,
    ) {}

    /**
     * @return array{fileNodeId: string, name: string, parentId: string}
     *
     * @throws JmapMethodException
     */
    public function save(string $username, MailAccount $account, string $blobId, string $name, ?string $parentId): array
    {
        $root = $this->rootKey($username, $account);
        $roots = $this->accounts->ensureAccountIndexed($username);
        $parentId ??= $this->defaultFolder($username, $root, $roots);
        $parent = $this->accounts->visibleLiveNode($parentId, $roots);
        if ($parent === null || ! $parent->is_dir) {
            throw new JmapMethodException('invalidArguments', 'parentId is not a folder you can see.');
        }
        $key = (string) $parent->storage_key;
        if ($key !== $root && ! str_starts_with($key, $root.'/')) {
            throw new JmapMethodException('forbidden', 'This mailbox saves only into its own Drive.');
        }
        $content = $this->blobs->resolve($account, $blobId);
        if ($content === null) {
            throw new JmapMethodException('invalidArguments', 'blobId is not an attachment of this mailbox.');
        }
        $stream = $content->open();
        if (! is_resource($stream)) {
            throw new JmapMethodException('serverFail', 'The attachment could not be read.');
        }
        // Drive's limit is the free space on the data disk, as for a Blob join.
        $size = (int) (fstat($stream)['size'] ?? 0);
        $free = $this->freeSpace->freeBytes($this->storage->data());
        if ($free !== null && $size > $free) {
            fclose($stream);
            throw new JmapMethodException('overQuota', 'There is no room left in Drive.');
        }
        try {
            $blob = $this->store->storeStream($username, $content->mediaType, $stream);
        } catch (StorageFullException) {
            throw new JmapMethodException('overQuota', 'There is no room left in Drive.');
        } catch (BlobTooLargeException) {
            throw new JmapMethodException('tooLarge', 'The attachment is larger than Drive takes.');
        } finally {
            fclose($stream);
        }
        $result = $this->nodes->apply($username, ['f' => [
            'parentId' => $parentId,
            'name' => $name,
            'blobId' => $blob['blobId'],
            'type' => $blob['type'],
        ]], [], [], 'rename', false, false);
        $created = $result['created']['f'] ?? null;
        if (! is_array($created)) {
            $error = $result['notCreated']['f'] ?? [];
            throw new JmapMethodException(
                (string) ($error['type'] ?? 'serverFail'),
                (string) ($error['description'] ?? 'Drive did not take the file.'),
            );
        }

        return ['fileNodeId' => (string) $created['id'], 'name' => (string) ($created['name'] ?? $name), 'parentId' => $parentId];
    }

    /** The top of the Drive this mailbox saves into: the user's own, or the Team's. */
    private function rootKey(string $username, MailAccount $account): string
    {
        return $account->isTeam() ? 'groups/'.$account->owner_id : 'users/'.$username;
    }

    /**
     * "Mail attachments" at the top of the mailbox's Drive, made on first use.
     *
     * @param  list<string>  $roots
     */
    private function defaultFolder(string $username, string $root, array $roots): string
    {
        if (! in_array($root, $roots, true)) {
            throw new JmapMethodException('forbidden', 'This Drive is not yours to save into.');
        }
        $top = $this->index->liveByKey($root);
        if ($top === null) {
            throw new JmapMethodException('serverFail', 'The Drive folder could not be found.');
        }
        $result = $this->nodes->apply($username, ['d' => ['parentId' => $top->node_id, 'name' => self::DEFAULT_FOLDER]], [], [], null, false, false);
        $id = $result['created']['d']['id'] ?? $result['notCreated']['d']['existingId'] ?? null;
        if (! is_string($id)) {
            $error = $result['notCreated']['d'] ?? [];
            throw new JmapMethodException((string) ($error['type'] ?? 'serverFail'), (string) ($error['description'] ?? 'The folder could not be made.'));
        }

        return $id;
    }
}
