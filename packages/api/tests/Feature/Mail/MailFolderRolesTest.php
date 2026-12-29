<?php

declare(strict_types=1);

namespace Tests\Feature\Mail;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Services\Mail\Jmap\MailJmapIds;
use App\Services\Mail\Sync\MailFolderRoles;
use App\Services\Mail\Write\MailMailboxSet;
use Tests\Support\WgwDatabaseTestCase;

/** A folder a person chooses for Sent, Trash, … wins over the server's flags and names (#401). */
final class MailFolderRolesTest extends WgwDatabaseTestCase
{
    public function test_a_chosen_folder_wins_inbox_stays_and_each_role_has_one_folder(): void
    {
        $detected = ['INBOX' => 'inbox', 'Sent' => 'sent', 'INBOX.Verzonden' => null, 'Trash' => 'trash', 'Old' => null];

        $this->assertSame(
            ['INBOX' => 'inbox', 'Sent' => null, 'INBOX.Verzonden' => 'sent', 'Trash' => 'trash', 'Old' => null],
            MailFolderRoles::resolve($detected, ['sent' => 'INBOX.Verzonden']),
        );
        // The inbox is never chosen away; a chosen folder that is gone changes nothing.
        $this->assertSame(
            ['INBOX' => 'inbox', 'Sent' => 'sent', 'INBOX.Verzonden' => null, 'Trash' => 'trash', 'Old' => null],
            MailFolderRoles::resolve($detected, ['trash' => 'INBOX', 'sent' => 'Gone']),
        );
        // A folder detected as Trash but chosen as Archive is the archive, and the trash has no folder.
        $this->assertSame(
            ['INBOX' => 'inbox', 'Sent' => 'sent', 'INBOX.Verzonden' => null, 'Trash' => 'archive', 'Old' => null],
            MailFolderRoles::resolve($detected, ['archive' => 'Trash']),
        );
    }

    public function test_mailbox_set_chooses_a_folder_moves_the_role_and_gives_it_back(): void
    {
        $account = $this->account();
        $inbox = $this->mailbox($account, 'INBOX', 'inbox');
        $sent = $this->mailbox($account, 'Sent', 'sent');
        $verzonden = $this->mailbox($account, 'INBOX.Verzonden', null);
        $account->sent_copy = MailAccount::SENT_COPY_SERVER;
        $account->save();
        $before = (int) $account->fresh()?->state_seq;

        $result = $this->set($account, ['update' => [$this->id($verzonden) => ['role' => 'sent']]]);

        $this->assertArrayHasKey($this->id($verzonden), $result['updated'] ?? []);
        $this->assertSame('sent', $verzonden->fresh()?->role);
        $this->assertNull($sent->fresh()?->role);
        $this->assertSame('sent', $sent->fresh()?->detected_role);
        $this->assertSame(['sent' => 'INBOX.Verzonden'], MailFolderRoles::chosen($account->fresh() ?? $account));
        // Another Sent: whether the provider files its own copy there is asked afresh.
        $this->assertSame(MailAccount::SENT_COPY_UNKNOWN, $account->fresh()?->sent_copy);
        $this->assertGreaterThan($before, (int) $account->fresh()?->state_seq);

        $this->set($account, ['update' => [$this->id($verzonden) => ['role' => null]]]);

        $this->assertNull($verzonden->fresh()?->role);
        $this->assertSame('sent', $sent->fresh()?->role);
        $this->assertSame([], MailFolderRoles::chosen($account->fresh() ?? $account));
        $this->assertSame('inbox', $inbox->fresh()?->role);
    }

    public function test_the_inbox_and_unknown_roles_are_refused(): void
    {
        $account = $this->account();
        $inbox = $this->mailbox($account, 'INBOX', 'inbox');
        $other = $this->mailbox($account, 'Other', null);

        $result = $this->set($account, ['update' => [
            $this->id($inbox) => ['role' => 'trash'],
            $this->id($other) => ['role' => 'inbox'],
        ]]);

        $this->assertSame('forbidden', $result['notUpdated'][$this->id($inbox)]['type'] ?? null);
        $this->assertSame('invalidProperties', $result['notUpdated'][$this->id($other)]['type'] ?? null);
        $this->assertSame('inbox', $inbox->fresh()?->role);
        $this->assertNull($other->fresh()?->role);
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private function set(MailAccount $account, array $args): array
    {
        return app(MailMailboxSet::class)->run($account, $args);
    }

    private function id(MailMailbox $mailbox): string
    {
        return MailJmapIds::id(MailJmapIds::MAILBOX, $mailbox->id);
    }

    private function account(): MailAccount
    {
        return MailAccount::query()->create([
            'jmap_id' => 'mail-roles0001', 'owner_type' => MailAccount::OWNER_USER, 'owner_id' => 'alice',
            'display_name' => 'Alice', 'email' => 'alice@example.test',
            'imap_host' => 'imap.example.test', 'imap_port' => 993, 'imap_security' => 'ssl', 'imap_login' => 'alice',
            'imap_password_enc' => 'sealed', 'smtp_host' => 'smtp.example.test', 'smtp_port' => 465, 'smtp_security' => 'ssl',
            'created_at' => time(), 'updated_at' => time(),
        ]);
    }

    private function mailbox(MailAccount $account, string $imapName, ?string $role): MailMailbox
    {
        return MailMailbox::query()->create([
            'account_id' => $account->id, 'imap_name' => $imapName, 'name_hash' => sha1($imapName), 'name' => $imapName,
            'role' => $role, 'detected_role' => $role, 'sort_order' => 1,
        ]);
    }
}
