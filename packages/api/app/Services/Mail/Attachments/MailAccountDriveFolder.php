<?php

declare(strict_types=1);

namespace App\Services\Mail\Attachments;

use App\Exceptions\ApiHttpException;
use App\Models\JmapFileNode;
use App\Models\MailAccount;
use App\Services\Jmap\FileNodes\FileNodeAccountSupport;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Storage\StorageKeyClass;

/**
 * The Drive folder a mailbox saves attachments into by default (#401). A mailbox saves only into
 * its owner's Drive (the user's own tree, or the Team's), so only a folder there can be chosen.
 * The choice is kept as the folder's FileNode id, so a rename or a move inside that Drive keeps
 * it; a folder deleted (moved to the Trash), archived or moved out no longer counts and saving
 * falls back to "Mail attachments".
 */
final class MailAccountDriveFolder
{
    public function __construct(
        private readonly FileNodeIndexService $index,
        private readonly FileNodeAccountSupport $accounts,
    ) {}

    /** The top of the Drive this mailbox saves into: the user's own, or the Team's. */
    public static function rootKey(MailAccount $account): string
    {
        return $account->isTeam() ? 'groups/'.$account->owner_id : 'users/'.$account->owner_id;
    }

    /** The chosen folder while it still is a folder of this mailbox's Drive, else null. */
    public function chosen(MailAccount $account): ?JmapFileNode
    {
        $id = $account->drive_folder_id;
        if ($id === null || $id === '') {
            return null;
        }
        $node = $this->index->liveByNodeId($id);

        return $node !== null && $node->is_dir && $this->inside($account, $node) ? $node : null;
    }

    /**
     * The chosen folder for the REST shape: its id and its path inside the mailbox's Drive
     * ("Projects / Receipts"; empty for the top of that Drive). Null means "Mail attachments".
     *
     * @return array{id: string, path: string}|null
     */
    public function describe(MailAccount $account): ?array
    {
        $node = $this->chosen($account);
        if ($node === null) {
            return null;
        }
        $root = self::rootKey($account);
        $relative = ltrim(substr((string) $node->storage_key, strlen($root)), '/');

        return ['id' => (string) $node->node_id, 'path' => str_replace('/', ' / ', $relative)];
    }

    /** Chooses `$folderId` (a folder `$username` sees in this mailbox's Drive), or null for the default. */
    public function choose(string $username, MailAccount $account, ?string $folderId): void
    {
        if ($folderId === null) {
            $account->drive_folder_id = null;
            $account->updated_at = time();
            $account->save();

            return;
        }
        $roots = $this->accounts->ensureAccountIndexed($username);
        $node = $this->accounts->visibleLiveNode($folderId, $roots);
        if ($node === null || ! $node->is_dir) {
            throw new ApiHttpException(400, 'folderId is not a folder you can see.', 'bad_request');
        }
        if (StorageKeyClass::classify((string) $node->storage_key) !== StorageKeyClass::Regular) {
            throw new ApiHttpException(400, 'folderId is not a folder you can save into.', 'bad_request');
        }
        if (! $this->inside($account, $node)) {
            throw new ApiHttpException(403, 'This mailbox saves only into its own Drive.', 'forbidden');
        }
        $account->drive_folder_id = (string) $node->node_id;
        $account->updated_at = time();
        $account->save();
    }

    private function inside(MailAccount $account, JmapFileNode $node): bool
    {
        $root = self::rootKey($account);
        $key = (string) $node->storage_key;

        if ($key !== $root && ! str_starts_with($key, $root.'/')) {
            return false;
        }

        // Trash, project archive, notes and attachment trees are not places to save into.
        return StorageKeyClass::classify($key) === StorageKeyClass::Regular;
    }
}
