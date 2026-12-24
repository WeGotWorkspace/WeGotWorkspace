<?php

declare(strict_types=1);

namespace App\Services\Mail\Write;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Services\Imap\ImapClient;
use App\Services\Imap\ImapException;
use App\Services\Imap\ImapNamespace;
use App\Services\Jmap\JmapMethodException;
use App\Services\Mail\Index\MailChangeLog;
use App\Services\Mail\Jmap\MailJmapIds;
use App\Services\Mail\Sync\MailFolderRoles;
use App\Services\Mail\Sync\MailFreshness;
use App\Services\Mail\Sync\MailSyncer;

/**
 * Mailbox/set (RFC 8621 §2.5) on a mail account (#401 chunk F): IMAP CREATE,
 * RENAME and DELETE, then a folder sync. A rename keeps the Mailbox id and
 * the ids of its Emails: the index rows of the folder and its sub-folders
 * get their new IMAP names before the sync sees them. Folders with a role
 * (Inbox, Sent, …) are not renamed or deleted.
 *
 * `role` can be set on update and create: the folder a person chose for Sent,
 * Drafts, Trash, Junk or Archive ({@see MailFolderRoles}); null gives the folder
 * back to what the server's flags and names say. That changes only the index,
 * never a folder on the server.
 */
final class MailMailboxSet
{
    public function __construct(
        private readonly MailFreshness $freshness,
        private readonly MailSyncer $syncer,
        private readonly MailCreationIds $creationIds,
        private readonly MailFolderRoles $roles,
    ) {}

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    public function run(MailAccount $account, array $args): array
    {
        $create = is_array($args['create'] ?? null) ? $args['create'] : [];
        $update = is_array($args['update'] ?? null) ? $args['update'] : [];
        $destroy = $args['destroy'] ?? [];
        if (! is_array($destroy) || ! array_is_list($destroy)) {
            throw new JmapMethodException('invalidArguments', 'destroy must be null or a list of ids.');
        }
        $removeEmails = ($args['onDestroyRemoveEmails'] ?? false) === true;
        $oldState = MailChangeLog::state($account);
        $ifInState = $args['ifInState'] ?? null;
        if ($ifInState !== null && $ifInState !== $oldState) {
            throw new JmapMethodException('stateMismatch');
        }

        $created = $notCreated = $updated = $notUpdated = $destroyed = $notDestroyed = [];
        foreach ($create as $creationId => $object) {
            try {
                $mailbox = $this->create($account, is_array($object) ? $object : []);
                $id = MailJmapIds::id(MailJmapIds::MAILBOX, $mailbox->id);
                $this->creationIds->remember((string) $creationId, $id);
                $created[$creationId] = ['id' => $id, 'totalEmails' => 0, 'unreadEmails' => 0, 'totalThreads' => 0, 'unreadThreads' => 0];
            } catch (MailSetException $e) {
                $notCreated[$creationId] = $e->toSetError();
            } catch (ImapException $e) {
                $notCreated[$creationId] = MailEmailSet::imapError($e);
            }
        }
        foreach ($update as $id => $patch) {
            try {
                $this->update($account, $this->mailbox($account, (string) $id), is_array($patch) ? $patch : []);
                $updated[$id] = null;
            } catch (MailSetException $e) {
                $notUpdated[$id] = $e->toSetError();
            } catch (ImapException $e) {
                $notUpdated[$id] = MailEmailSet::imapError($e);
            }
        }
        foreach ($destroy as $id) {
            $key = is_string($id) ? $id : '';
            try {
                $this->destroy($account, $this->mailbox($account, $key), $removeEmails);
                $destroyed[] = $key;
            } catch (MailSetException $e) {
                $notDestroyed[$key] = $e->toSetError();
            } catch (ImapException $e) {
                $notDestroyed[$key] = MailEmailSet::imapError($e);
            }
        }
        $account->refresh();

        return MailEmailSet::response($account, $oldState, compact('created', 'updated', 'destroyed', 'notCreated', 'notUpdated', 'notDestroyed'));
    }

    /** @param  array<string, mixed>  $object */
    private function create(MailAccount $account, array $object): MailMailbox
    {
        $role = array_key_exists('role', $object) ? $this->role($object['role']) : null;
        $name = $this->name($object['name'] ?? null);
        $parent = ($object['parentId'] ?? null) !== null ? $this->mailbox($account, (string) $object['parentId']) : null;

        $mailbox = $this->freshness->write($account, function (MailAccount $fresh, ImapClient $client) use ($name, $parent, $role): MailMailbox {
            $full = $this->fullName($client, $parent, $name);
            $client->createFolder($full);
            $this->syncer->syncFolders($fresh, $client);
            $mailbox = MailMailbox::query()->where('account_id', $fresh->id)->where('name_hash', sha1($full))->first();
            if ($mailbox === null) {
                throw new MailSetException('serverFail', 'The server did not list the new folder.');
            }

            // Under the same lock, so a created folder is never reported as failed.
            if ($role !== null) {
                $this->roles->choose($fresh, $mailbox, $role);
            }

            return $mailbox->refresh();
        });

        return $mailbox;
    }

    /** @param  array<string, mixed>  $patch */
    private function update(MailAccount $account, MailMailbox $mailbox, array $patch): void
    {
        foreach (array_keys($patch) as $property) {
            if (! in_array($property, ['name', 'parentId', 'sortOrder', 'isSubscribed', 'role'], true)) {
                throw MailSetException::invalid('Only name, parentId and role can change.', [(string) $property]);
            }
        }
        $role = array_key_exists('role', $patch) ? $this->role($patch['role']) : false;
        if ($role !== false && strcasecmp($mailbox->imap_name, 'INBOX') === 0) {
            throw new MailSetException('forbidden', 'The inbox keeps its role.');
        }
        if (array_key_exists('name', $patch) || array_key_exists('parentId', $patch)) {
            // The role is chosen inside the rename's lock, after it, so the choice keeps the new name.
            $this->move($account, $mailbox, $patch, $role);
        } elseif ($role !== false) {
            $this->freshness->indexWrite($account, fn (MailAccount $fresh) => $this->roles->choose($fresh, $mailbox->refresh(), $role));
        }
    }

    /** @param  array<string, mixed>  $patch */
    private function move(MailAccount $account, MailMailbox $mailbox, array $patch, string|false|null $role): void
    {
        if ($mailbox->role !== null) {
            throw new MailSetException('forbidden', 'A folder with a role keeps its name and place.');
        }
        $name = array_key_exists('name', $patch) ? $this->name($patch['name']) : $mailbox->name;
        $parentId = array_key_exists('parentId', $patch) ? $patch['parentId'] : ($mailbox->parent_id !== null ? MailJmapIds::id(MailJmapIds::MAILBOX, $mailbox->parent_id) : null);
        $parent = $parentId !== null ? $this->mailbox($account, (string) $parentId) : null;
        for ($walk = $parent; $walk !== null; $walk = $walk->parent_id !== null ? MailMailbox::query()->find($walk->parent_id) : null) {
            if ($walk->id === $mailbox->id) {
                throw MailSetException::invalid('A folder cannot move into itself.', ['parentId']);
            }
        }
        $this->freshness->write($account, function (MailAccount $fresh, ImapClient $client) use ($mailbox, $parent, $name, $role): void {
            $old = $mailbox->imap_name;
            $new = $this->fullName($client, $parent, $name);
            if ($new === $old) {
                if ($role !== false) {
                    $this->roles->choose($fresh, $mailbox->refresh(), $role);
                }

                return;
            }
            $client->renameFolder($old, $new);
            $delimiter = $client->folders()[0]->delimiter ?? '';
            // Keep the ids: the folder and everything under it get their new names first.
            foreach (MailMailbox::query()->where('account_id', $fresh->id)->get() as $row) {
                if ($row->imap_name === $old || ($delimiter !== '' && str_starts_with($row->imap_name, $old.$delimiter))) {
                    $row->imap_name = $new.substr($row->imap_name, strlen($old));
                    $row->name_hash = sha1($row->imap_name);
                    $row->save();
                }
            }
            MailFolderRoles::renamed($fresh, $old, $new, $delimiter);
            $this->syncer->syncFolders($fresh, $client);
            $this->freshnessTouch($fresh, $mailbox);
            if ($role !== false) {
                $this->roles->choose($fresh, $mailbox->refresh(), $role);
            }
        });
    }

    private function destroy(MailAccount $account, MailMailbox $mailbox, bool $removeEmails): void
    {
        if ($mailbox->role !== null) {
            throw new MailSetException('forbidden', 'A folder with a role cannot be deleted.');
        }
        if (MailMailbox::query()->where('parent_id', $mailbox->id)->exists()) {
            throw new MailSetException('mailboxHasChild', 'Delete the folders inside it first.');
        }
        $this->freshness->write($account, function (MailAccount $fresh, ImapClient $client) use ($mailbox, $removeEmails): void {
            // The index may not know this folder yet: ask the server.
            if (! $removeEmails && $client->select($mailbox->imap_name, true)->exists > 0) {
                throw new MailSetException('mailboxHasEmail', 'The folder still has messages.');
            }
            $client->unselect();
            $client->deleteFolder($mailbox->imap_name);
            $this->syncer->syncFolders($fresh, $client);
        });
    }

    private function freshnessTouch(MailAccount $account, MailMailbox $mailbox): void
    {
        $mailbox->refresh();
        $account->last_fetched_at = time();
        $account->save();
    }

    private function fullName(ImapClient $client, ?MailMailbox $parent, string $name): string
    {
        $folders = $client->folders();
        $delimiter = $folders[0]->delimiter ?? null;
        if ($parent !== null) {
            if ($delimiter === null || str_contains($name, $delimiter)) {
                throw MailSetException::invalid('The name cannot contain "'.$delimiter.'".', ['name']);
            }

            return $parent->imap_name.$delimiter.$name;
        }
        $namespace = $client->namespaces()->personal($delimiter);
        try {
            return (new ImapNamespace($namespace->prefix, $namespace->delimiter))->fullName([$name]);
        } catch (ImapException) {
            throw MailSetException::invalid('The name cannot contain "'.$delimiter.'".', ['name']);
        }
    }

    private function name(mixed $name): string
    {
        if (! is_string($name) || trim($name) === '' || mb_strlen($name) > 255 || preg_match('/[\x00-\x1f\x7f*%]/', $name) === 1) {
            throw MailSetException::invalid('A folder needs a name of at most 255 characters.', ['name']);
        }

        return trim($name);
    }

    private function role(mixed $role): ?string
    {
        if ($role === null) {
            return null;
        }
        if (! is_string($role) || ! in_array($role, MailFolderRoles::CHOOSABLE, true)) {
            throw MailSetException::invalid('role is one of '.implode(', ', MailFolderRoles::CHOOSABLE).', or null.', ['role']);
        }

        return $role;
    }

    private function mailbox(MailAccount $account, string $id): MailMailbox
    {
        $rowId = MailJmapIds::row(MailJmapIds::MAILBOX, $this->creationIds->resolve($id));
        $mailbox = $rowId === null ? null : MailMailbox::query()->where('account_id', $account->id)->find($rowId);
        if ($mailbox === null) {
            throw new MailSetException('notFound', 'No such mailbox.');
        }

        return $mailbox;
    }
}
