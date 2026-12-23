<?php

declare(strict_types=1);

namespace Tests\Feature\Mail;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Services\Imap\ImapClient;
use App\Services\Imap\ImapEndpoint;
use App\Services\Imap\ImapSocketTransport;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\IdentityGetMethod;
use App\Services\Mail\Sync\MailFetcher;
use Illuminate\Support\Facades\Cache;
use Illuminate\Testing\TestResponse;
use Tests\Support\AdminTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The Mail server code against a real provider mailbox (#401). Opt-in and never in CI:
 * WGW_TEST_PROVIDER_ACCOUNTS names a JSON file of accounts (the keys of the mail spike's
 * accounts.example.json), WGW_TEST_PROVIDER the entry, WGW_TEST_PROVIDER_REPORT where the
 * result goes.
 *
 * Nothing the account holds is printed or asserted on: the report has counts and booleans
 * only, and a failing step reports its name and exception class. Reads are read-only
 * (BODY.PEEK). Writes stay inside `INBOX.wgw-e2e`, which must be the name the server's own
 * NAMESPACE gives, or nothing is written. At most two messages go out, to the account's own
 * address with a `[wgw-e2e]` subject. Everything this test made is removed afterwards.
 */
final class MailProviderContractTest extends WgwDatabaseTestCase
{
    use AdminTestFixtures;

    private const FOLDER = 'wgw-e2e';

    private const EXPECTED_FULL_NAME = 'INBOX.wgw-e2e';

    /** @var array<string, mixed> */
    private array $account = [];

    /** @var array<string, int|bool|string|list<string>|null> */
    private array $report = [];

    /** @var list<string> Message-IDs this test made */
    private array $ours = [];

    private string $step = 'setup';

    /** Whether this run created `INBOX.wgw-e2e.moved`; only then does cleanup delete it. */
    private bool $createdMoved = false;

    private string $token = '';

    protected function setUp(): void
    {
        parent::setUp();
        $file = (string) getenv('WGW_TEST_PROVIDER_ACCOUNTS');
        $entry = (string) getenv('WGW_TEST_PROVIDER');
        if ($file === '' || $entry === '' || ! is_readable($file)) {
            $this->markTestSkipped('Set WGW_TEST_PROVIDER_ACCOUNTS and WGW_TEST_PROVIDER to run against a real mailbox.');
        }
        $accounts = json_decode((string) file_get_contents($file), true);
        if (! is_array($accounts) || ! is_array($accounts[$entry] ?? null)) {
            $this->markTestSkipped('The provider entry is missing.');
        }
        $this->account = $accounts[$entry];
        $this->setUpAdminFixtures();
        Cache::flush();
        $this->token = $this->issueBearerTokenFor('bob');
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_the_mail_server_code_against_a_real_provider(): void
    {
        $failed = null;
        $createdFolder = false;
        try {
            $accountId = $this->connect();
            $mailboxes = $this->folders($accountId);
            $this->readOnly($accountId, $mailboxes);
            $this->step = 'namespace';
            $createdFolder = $this->guardAndCreateFolder($accountId);
            if ($this->report['writes_allowed'] === true) {
                $this->writes($accountId);
                $this->changedSince($accountId);
                if (getenv('WGW_TEST_PROVIDER_NO_SEND') !== '1') {
                    $this->send($accountId);
                }
            }
        } catch (\Throwable $e) {
            // Only this test's own messages (method name and JMAP error type); never the server's text.
            $own = str_starts_with($e->getMessage(), 'contract: ') ? ' '.substr($e->getMessage(), 10) : '';
            $failed = $this->step.': '.$e::class.($e->getCode() !== 0 ? ' '.$e->getCode() : '').$own;
            $this->report['failed_step'] = $failed;
        } finally {
            $this->step = 'cleanup';
            try {
                $this->cleanUp($createdFolder);
            } catch (\Throwable $e) {
                $this->report['cleanup_error'] = $e::class;
            }
            $path = (string) getenv('WGW_TEST_PROVIDER_REPORT');
            if ($path !== '') {
                file_put_contents($path, json_encode($this->report, JSON_PRETTY_PRINT)."\n");
            }
        }
        $this->assertNull($failed, 'A step failed; see the report.');
        $this->assertSame(0, $this->report['cleanup_left'] ?? -1, 'Cleanup left messages behind.');
        $this->assertContract();
    }

    /** The contract results for this run's own work; mailbox-dependent counts stay unasserted. */
    private function assertContract(): void
    {
        $must = ['inbox_found'];
        if (array_key_exists('read_left_seen_unchanged', $this->report)) {
            $must[] = 'read_left_seen_unchanged';
        }
        if (array_key_exists('folder_created', $this->report)) {
            array_push($must, 'folder_created', 'folder_name_exact');
        }
        if ($this->report['writes_allowed'] === true) {
            array_push($must, 'flag_set_on_server', 'seen_cleared_on_server', 'subfolder_name_exact', 'move_left_source', 'delete_ok', 'delete_gone_on_server', 'delete_kept_other', 'subfolder_deleted', 'changedsince_flag_seen', 'cleanup_folder_gone');
            foreach ([1, 2] as $n) {
                if (array_key_exists('send'.$n.'_accepted', $this->report)) {
                    array_push($must, 'send'.$n.'_accepted', 'send'.$n.'_draft_removed', 'send'.$n.'_delivered_inbox');
                }
            }
            if (array_key_exists('fetch_ran', $this->report)) {
                $must[] = 'fetch_ran';
            }
        }
        foreach ($must as $key) {
            $this->assertTrue($this->report[$key] ?? false, 'Contract result is not true: '.$key);
        }
        if ($this->report['writes_allowed'] === true) {
            $this->assertSame(2, $this->report['append_created'] ?? null, 'Both messages are created.');
            $this->assertSame(2, $this->report['append_on_server'] ?? null, 'Both messages reach the server.');
            $this->assertSame(1, $this->report['move_in_target'] ?? null, 'The move lands once.');
            foreach ([1, 2] as $n) {
                if (array_key_exists('send'.$n.'_accepted', $this->report)) {
                    $this->assertSame(1, $this->report['send'.$n.'_sent_copies'] ?? null, 'Send '.$n.' leaves one Sent copy.');
                }
            }
            if (array_key_exists('fetch_indexed_sends', $this->report)) {
                $this->assertSame(2, $this->report['fetch_indexed_sends'], 'Fetch indexes both sends.');
            }
        }
    }

    private function connect(): string
    {
        $this->step = 'connect';
        $a = $this->account;
        $response = $this->withBearer($this->token)->putJson('/api/v1/mail/account', [
            'name' => 'WGW e2e',
            'email' => $a['email'],
            'imap' => ['host' => $a['imap_host'], 'port' => (int) ($a['imap_port'] ?? 993), 'security' => $a['imap_security'] ?? 'ssl', 'username' => $a['user'], 'password' => $a['password']],
            'smtp' => ['host' => $a['smtp_host'], 'port' => (int) ($a['smtp_port'] ?? 587), 'security' => $a['smtp_security'] ?? 'starttls', 'username' => $a['smtp_user'] ?? $a['user'], 'password' => $a['smtp_password'] ?? $a['password']],
        ]);
        $this->report['connect_status'] = $response->status();
        $this->report['connect_code'] = is_string($response->json('code')) ? $response->json('code') : null;
        if ($response->status() !== 200) {
            throw new \RuntimeException('contract: connect', $response->status());
        }

        return (string) $response->json('account.accountId');
    }

    /** @return list<array<string, mixed>> */
    private function folders(string $accountId): array
    {
        $this->step = 'folders';
        $list = $this->jmapCall('Mailbox/get', ['accountId' => $accountId, 'ids' => null])['list'];
        $roles = array_values(array_filter(array_map(fn (array $m): ?string => $m['role'] ?? null, $list)));
        sort($roles);
        $inbox = $this->byRole($list, 'inbox');
        $this->report['folders_total'] = count($list);
        $this->report['roles'] = $roles;
        $this->report['roles_unique'] = count($roles) === count(array_unique($roles));
        foreach (['sent', 'drafts', 'trash', 'junk', 'archive'] as $role) {
            $mailbox = $this->byRole($list, $role);
            $row = $mailbox === null ? null : MailMailbox::query()->find((int) substr((string) $mailbox['id'], 1));
            $this->report[$role.'_imap_under_inbox_prefix'] = $row === null ? null : str_starts_with((string) $row->imap_name, 'INBOX.');
            $this->report[$role.'_shown_top_level'] = $mailbox === null ? null : ($mailbox['parentId'] ?? null) === null;
        }
        $this->report['inbox_found'] = $inbox !== null;
        $this->report['folders_with_counts'] = count(array_filter($list, fn (array $m): bool => is_int($m['totalEmails'] ?? null)));

        return $list;
    }

    /** @param  list<array<string, mixed>>  $mailboxes */
    private function readOnly(string $accountId, array $mailboxes): void
    {
        $this->step = 'read';
        $inbox = $this->byRole($mailboxes, 'inbox');
        $ids = $this->jmapCall('Email/query', ['accountId' => $accountId, 'filter' => ['inMailbox' => $inbox['id']], 'limit' => 20])['ids'];
        $this->report['inbox_listed'] = count($ids);
        $emails = $ids === [] ? [] : $this->jmapCall('Email/get', ['accountId' => $accountId, 'ids' => $ids, 'properties' => ['threadId', 'keywords', 'preview', 'hasAttachment', 'size']])['list'];
        $this->report['inbox_with_preview'] = count(array_filter($emails, fn (array $e): bool => ($e['preview'] ?? '') !== ''));
        $this->report['inbox_with_attachment'] = count(array_filter($emails, fn (array $e): bool => ($e['hasAttachment'] ?? false) === true));
        $threads = $emails === [] ? [] : $this->jmapCall('Thread/get', ['accountId' => $accountId, 'ids' => array_values(array_unique(array_column($emails, 'threadId')))])['list'];
        $this->report['threads'] = count($threads);
        $this->report['threads_multi'] = count(array_filter($threads, fn (array $t): bool => count($t['emailIds']) > 1));
        $this->report['threads_across_folders'] = 0;
        foreach ($threads as $thread) {
            if (count($thread['emailIds']) > 1) {
                $members = $this->jmapCall('Email/get', ['accountId' => $accountId, 'ids' => $thread['emailIds'], 'properties' => ['mailboxIds']])['list'];
                $folders = [];
                foreach ($members as $member) {
                    $folders += $member['mailboxIds'];
                }
                $this->report['threads_across_folders'] += count($folders) > 1 ? 1 : 0;
            }
        }
        if ($ids !== []) {
            $first = $ids[0];
            $before = $this->jmapCall('Email/get', ['accountId' => $accountId, 'ids' => [$first], 'properties' => ['keywords']])['list'][0]['keywords'];
            $body = $this->jmapCall('Email/get', ['accountId' => $accountId, 'ids' => [$first], 'properties' => ['bodyValues', 'textBody', 'htmlBody'], 'fetchAllBodyValues' => true])['list'][0];
            $this->report['body_read'] = ($body['bodyValues'] ?? []) !== [];
            MailMailbox::query()->find((int) substr((string) $inbox['id'], 1))?->forceFill(['synced_at' => time() - 31])->save();
            $this->jmapCall('Email/query', ['accountId' => $accountId, 'filter' => ['inMailbox' => $inbox['id']], 'limit' => 1]);
            $after = $this->jmapCall('Email/get', ['accountId' => $accountId, 'ids' => [$first], 'properties' => ['keywords']])['list'][0]['keywords'] ?? [];
            $this->report['read_left_seen_unchanged'] = (($before['$seen'] ?? false) === ($after['$seen'] ?? false));
        }
        $any = $this->jmapCall('Email/query', ['accountId' => $accountId, 'limit' => 20])['ids'];
        $this->report['account_wide_listed'] = count($any);
        $sent = $this->byRole($mailboxes, 'sent');
        $this->report['sent_listed'] = $sent === null ? null : count($this->jmapCall('Email/query', ['accountId' => $accountId, 'filter' => ['inMailbox' => $sent['id']], 'limit' => 20])['ids']);
        $account = MailAccount::query()->where('jmap_id', $accountId)->firstOrFail();
        $inboxRow = MailMailbox::query()->where('account_id', $account->id)->where('role', 'inbox')->firstOrFail();
        $this->report['inbox_has_modseq'] = $inboxRow->highest_modseq !== null;
    }

    /** @param  list<array<string, mixed>>  $mailboxes */
    private function guardAndCreateFolder(string $accountId): bool
    {
        $client = $this->imap();
        $folders = $client->folders();
        $delimiter = $folders[0]->delimiter ?? null;
        $namespace = $client->namespaces()->personal($delimiter);
        $this->report['namespace_prefix_is_inbox_dot'] = $namespace->prefix === 'INBOX.';
        $this->report['delimiter_is_dot'] = $delimiter === '.';
        $this->report['uidplus'] = $client->hasCapability('UIDPLUS');
        $this->report['condstore'] = $client->hasCapability('CONDSTORE') || $client->hasCapability('QRESYNC');
        // Writes only into folders this run creates: a pre-existing test folder or subfolder may be the user's.
        $exists = false;
        foreach ($folders as $folder) {
            $exists = $exists || $folder->name === self::EXPECTED_FULL_NAME || $folder->name === self::EXPECTED_FULL_NAME.'.moved';
        }
        $client->logout();
        $wouldBe = $namespace->prefix.self::FOLDER;
        // Writes need UIDPLUS too: cleanup removes exactly our UIDs, never other \Deleted mail.
        $this->report['writes_allowed'] = $wouldBe === self::EXPECTED_FULL_NAME && $this->report['uidplus'] === true && ! $exists;
        $this->report['test_folder_existed'] = $exists;
        if ($this->report['writes_allowed'] !== true) {
            return false;
        }
        $this->step = 'create folder';
        $created = $this->jmapCall('Mailbox/set', ['accountId' => $accountId, 'create' => ['f' => ['name' => self::FOLDER, 'parentId' => null]]]);
        $this->report['folder_created'] = isset($created['created']['f']['id']);
        $row = MailMailbox::query()->where('name_hash', sha1(self::EXPECTED_FULL_NAME))->first();
        $this->report['folder_name_exact'] = $row !== null;
        if ($row === null) {
            $this->report['writes_allowed'] = false;
        }

        return $this->report['folder_created'] === true;
    }

    private function writes(string $accountId): void
    {
        $this->step = 'append';
        $folder = $this->folderId(self::EXPECTED_FULL_NAME);
        $created = $this->jmapCall('Email/set', ['accountId' => $accountId, 'create' => [
            'a' => $this->message($folder, '[wgw-e2e] contract A', ['$seen' => true]),
            'b' => $this->message($folder, '[wgw-e2e] contract B', ['$seen' => true]),
        ]]);
        $a = $created['created']['a']['id'] ?? null;
        $b = $created['created']['b']['id'] ?? null;
        $this->report['append_created'] = count(array_filter([$a, $b]));
        $mids = [];
        foreach ($this->jmapCall('Email/get', ['accountId' => $accountId, 'ids' => array_values(array_filter([$a, $b])), 'properties' => ['messageId']])['list'] as $m) {
            $mids[(string) $m['id']] = (string) $m['messageId'][0];
        }
        // Keep A first and B second whatever order the server answered in.
        foreach ([$a, $b] as $id) {
            if (! isset($mids[(string) $id])) {
                throw new \RuntimeException('contract: append not readable back');
            }
            $this->ours[] = $mids[(string) $id];
        }
        $this->report['append_on_server'] = $this->countOnServer(self::EXPECTED_FULL_NAME);

        $this->step = 'flags';
        $this->jmapCall('Email/set', ['accountId' => $accountId, 'update' => [$a => ['keywords/$flagged' => true, 'keywords/$seen' => false]]]);
        $flags = $this->serverFlags(self::EXPECTED_FULL_NAME, $this->ours[0]);
        $this->report['flag_set_on_server'] = in_array('\\Flagged', $flags, true);
        $this->report['seen_cleared_on_server'] = ! in_array('\\Seen', $flags, true);

        $this->step = 'move';
        $sub = $this->jmapCall('Mailbox/set', ['accountId' => $accountId, 'create' => ['s' => ['name' => 'moved', 'parentId' => $folder]]]);
        $subId = $sub['created']['s']['id'] ?? null;
        $this->createdMoved = $subId !== null;
        $this->report['subfolder_name_exact'] = MailMailbox::query()->where('name_hash', sha1(self::EXPECTED_FULL_NAME.'.moved'))->exists();
        $this->jmapCall('Email/set', ['accountId' => $accountId, 'update' => [$a => ['mailboxIds' => [$subId => true]]]]);
        $this->report['move_in_target'] = $this->countOnServer(self::EXPECTED_FULL_NAME.'.moved', $this->ours[0]);
        $this->report['move_left_source'] = $this->countOnServer(self::EXPECTED_FULL_NAME, $this->ours[0]) === 0;

        $this->step = 'delete';
        $moved = $this->jmapCall('Email/query', ['accountId' => $accountId, 'filter' => ['inMailbox' => $subId]])['ids'];
        $destroyed = $this->jmapCall('Email/set', ['accountId' => $accountId, 'destroy' => $moved]);
        $this->report['delete_ok'] = count($destroyed['destroyed'] ?? []) === count($moved) && $moved !== [];
        $this->report['delete_gone_on_server'] = $this->countOnServer(self::EXPECTED_FULL_NAME.'.moved', $this->ours[0]) === 0;
        $this->report['delete_kept_other'] = $this->countOnServer(self::EXPECTED_FULL_NAME, $this->ours[1]) === 1;

        $this->step = 'folder delete';
        $gone = $this->jmapCall('Mailbox/set', ['accountId' => $accountId, 'destroy' => [$subId]]);
        $this->report['subfolder_deleted'] = in_array($subId, $gone['destroyed'] ?? [], true);
    }

    /** Another program flags message B; the next sync of the folder picks it up through CHANGEDSINCE. */
    private function changedSince(string $accountId): void
    {
        $this->step = 'changedsince';
        $folder = $this->folderId(self::EXPECTED_FULL_NAME);
        // A first sync of the folder records its HIGHESTMODSEQ; the next one asks CHANGEDSINCE that.
        $this->jmapCall('Email/query', ['accountId' => $accountId, 'filter' => ['inMailbox' => $folder]]);
        $row = MailMailbox::query()->where('name_hash', sha1(self::EXPECTED_FULL_NAME))->firstOrFail();
        $before = $row->highest_modseq;
        $this->report['folder_has_modseq'] = $before !== null;
        $client = $this->imap();
        $client->select(self::EXPECTED_FULL_NAME);
        $uids = $client->searchHeaderUids('Message-ID', $this->ours[1]);
        $client->store(implode(',', $uids), ImapClient::FLAGS_ADD, ['\\Flagged']);
        $client->logout();
        $row->forceFill(['synced_at' => time() - 31])->save();
        $ids = $this->jmapCall('Email/query', ['accountId' => $accountId, 'filter' => ['inMailbox' => $folder]])['ids'];
        $keywords = $ids === [] ? [] : $this->jmapCall('Email/get', ['accountId' => $accountId, 'ids' => $ids, 'properties' => ['keywords']])['list'];
        $this->report['changedsince_flag_seen'] = count(array_filter($keywords, fn (array $e): bool => ($e['keywords']['$flagged'] ?? false) === true)) === 1;
        $after = MailMailbox::query()->find($row->id)?->highest_modseq;
        $this->report['changedsince_modseq_advanced'] = $before !== null && $after !== null && $after > $before;
    }

    private function send(string $accountId): void
    {
        $folder = $this->folderId(self::EXPECTED_FULL_NAME);
        $account = MailAccount::query()->where('jmap_id', $accountId)->firstOrFail();
        foreach ([1, 2] as $n) {
            $this->step = 'send '.$n;
            $draft = $this->jmapCall('Email/set', ['accountId' => $accountId, 'create' => ['d' => $this->message($folder, '[wgw-e2e] contract send '.$n, ['$seen' => true, '$draft' => true])]]);
            $id = $draft['created']['d']['id'];
            $mid = (string) $this->jmapCall('Email/get', ['accountId' => $accountId, 'ids' => [$id], 'properties' => ['messageId']])['list'][0]['messageId'][0];
            $this->ours[] = $mid;
            $response = $this->jmap([
                ['EmailSubmission/set', ['accountId' => $accountId, 'create' => ['s' => ['identityId' => IdentityGetMethod::ID, 'emailId' => $id]], 'onSuccessDestroyEmail' => ['#s']], 'c'],
            ]);
            $first = $response->json('methodResponses.0');
            if (($first[0] ?? '') === 'EmailSubmission/set') {
                $this->assertSetSucceeded('EmailSubmission/set', $first[1]);
            }
            $this->report['send'.$n.'_accepted'] = ($first[0] ?? '') === 'EmailSubmission/set' && isset($first[1]['created']['s']);
            $sentRow = MailMailbox::query()->where('account_id', $account->id)->where('role', 'sent')->first();
            $this->report['send'.$n.'_sent_copies'] = $sentRow === null ? null : $this->countOnServer((string) $sentRow->imap_name, $mid);
            $this->report['send'.$n.'_draft_removed'] = $this->countOnServer(self::EXPECTED_FULL_NAME, $mid) === 0;
            $this->report['sent_copy_mode'] = MailAccount::query()->find($account->id)?->sent_copy;
            $this->report['send'.$n.'_delivered_inbox'] = $this->waitFor('INBOX', $mid, 90);
        }

        $this->step = 'fetch';
        $inboxRow = MailMailbox::query()->where('account_id', $account->id)->where('role', 'inbox')->firstOrFail();
        $before = $inboxRow->highest_modseq;
        $this->report['fetch_ran'] = app(MailFetcher::class)->fetch(MailAccount::query()->findOrFail($account->id));
        $after = MailMailbox::query()->find($inboxRow->id)?->highest_modseq;
        $this->report['fetch_modseq_advanced'] = $before !== null && $after !== null && $after > $before;
        $sends = array_slice($this->ours, 2);
        $inInbox = $this->messageIdsIn($accountId, ['inMailbox' => $this->folderIdByRole($account, 'inbox'), 'subject' => '[wgw-e2e] contract send']);
        $this->report['fetch_indexed_sends'] = count(array_intersect($sends, array_keys($inInbox)));
        $anywhere = $this->messageIdsIn($accountId, ['subject' => '[wgw-e2e] contract send']);
        $this->report['send_copies_indexed_account_wide'] = array_sum(array_map(fn (string $mid): int => count($anywhere[$mid] ?? []), $sends));
        $shared = 0;
        foreach ($sends as $mid) {
            $shared += count(array_unique($anywhere[$mid] ?? [])) === 1 && count($anywhere[$mid] ?? []) > 1 ? 1 : 0;
        }
        $this->report['send_copies_share_thread'] = $shared;
    }

    /**
     * Message-ID => the thread ids of the indexed copies, for a query.
     *
     * @param  array<string, mixed>  $filter
     * @return array<string, list<string>>
     */
    private function messageIdsIn(string $accountId, array $filter): array
    {
        $ids = $this->jmapCall('Email/query', ['accountId' => $accountId, 'filter' => $filter])['ids'];
        $out = [];
        foreach ($ids === [] ? [] : $this->jmapCall('Email/get', ['accountId' => $accountId, 'ids' => $ids, 'properties' => ['messageId', 'threadId']])['list'] as $e) {
            $out[(string) ($e['messageId'][0] ?? '')][] = (string) $e['threadId'];
        }

        return $out;
    }

    private function cleanUp(bool $createdFolder): void
    {
        if ($this->ours === [] && ! $createdFolder) {
            $this->report['cleanup_left'] = 0;

            return;
        }
        $client = $this->imap();
        $uidplus = $client->hasCapability('UIDPLUS');
        $roles = [];
        foreach ($client->folders(true) as $folder) {
            if (in_array($folder->role, ['sent', 'junk', 'trash'], true)) {
                $roles[] = $folder->name;
            }
        }
        $places = array_values(array_unique(array_merge(['INBOX', self::EXPECTED_FULL_NAME.'.moved', self::EXPECTED_FULL_NAME], $roles)));
        $existing = array_map(fn ($f): string => $f->name, $client->folders());
        $left = 0;
        foreach ($places as $place) {
            if (! in_array($place, $existing, true)) {
                continue;
            }
            $client->select($place);
            $uids = [];
            foreach ($this->ours as $mid) {
                $uids = array_merge($uids, $client->searchHeaderUids('Message-ID', $mid));
            }
            if ($uids !== [] && $uidplus) {
                $set = implode(',', array_unique($uids));
                $client->store($set, ImapClient::FLAGS_ADD, ['\\Deleted']);
                $client->expunge($set);
            }
            foreach ($this->ours as $mid) {
                $left += count($client->searchHeaderUids('Message-ID', $mid));
            }
        }
        $client->examine('INBOX');
        foreach ([$this->createdMoved ? self::EXPECTED_FULL_NAME.'.moved' : null, $createdFolder ? self::EXPECTED_FULL_NAME : null] as $name) {
            if ($name !== null && in_array($name, $existing, true)) {
                $client->deleteFolder($name);
            }
        }
        $after = array_map(fn ($f): string => $f->name, $client->folders());
        $client->logout();
        $this->report['cleanup_left'] = $left;
        $this->report['cleanup_folder_gone'] = ! $createdFolder || ! in_array(self::EXPECTED_FULL_NAME, $after, true);
        $this->report['messages_made'] = count($this->ours);
    }

    /**
     * @param  array<string, bool>  $keywords
     * @return array<string, mixed>
     */
    private function message(string $folder, string $subject, array $keywords): array
    {
        $self = [['name' => 'WGW e2e', 'email' => (string) $this->account['email']]];

        return [
            'mailboxIds' => [$folder => true],
            'keywords' => $keywords,
            'from' => $self,
            'to' => $self,
            'subject' => $subject,
            'textBody' => [['partId' => 't', 'type' => 'text/plain']],
            'bodyValues' => ['t' => ['value' => 'Automated Mail contract test. Removed after the run.']],
        ];
    }

    private function countOnServer(string $folder, ?string $messageId = null): int
    {
        $client = $this->imap();
        $client->select($folder, true);
        $count = 0;
        foreach ($messageId === null ? $this->ours : [$messageId] as $mid) {
            $count += count($client->searchHeaderUids('Message-ID', $mid));
        }
        $client->logout();

        return $count;
    }

    /** @return list<string> */
    private function serverFlags(string $folder, string $messageId): array
    {
        $client = $this->imap();
        $client->select($folder, true);
        $uids = $client->searchHeaderUids('Message-ID', $messageId);
        $flags = $uids === [] ? [] : (array_values($client->fetchMeta(implode(',', $uids))->messages)[0]->flags ?? []);
        $client->logout();

        return array_values(array_map('strval', $flags));
    }

    private function waitFor(string $folder, string $messageId, int $seconds): bool
    {
        for ($until = time() + $seconds; time() < $until; sleep(3)) {
            if ($this->countOnServer($folder, $messageId) > 0) {
                return true;
            }
        }

        return false;
    }

    private function imap(): ImapClient
    {
        $a = $this->account;
        $host = (string) $a['imap_host'];
        $client = new ImapClient(new ImapSocketTransport);
        $security = ($a['imap_security'] ?? 'ssl') === 'ssl' ? ImapEndpoint::SECURITY_SSL : ImapEndpoint::SECURITY_STARTTLS;
        $client->connect(new ImapEndpoint($host, gethostbyname($host), (int) ($a['imap_port'] ?? 993), $security, true), (string) $a['user'], (string) $a['password']);

        return $client;
    }

    private function folderId(string $imapName): string
    {
        return 'b'.MailMailbox::query()->where('name_hash', sha1($imapName))->firstOrFail()->id;
    }

    private function folderIdByRole(MailAccount $account, string $role): string
    {
        return 'b'.MailMailbox::query()->where('account_id', $account->id)->where('role', $role)->firstOrFail()->id;
    }

    /**
     * @param  list<array<string, mixed>>  $list
     * @return array<string, mixed>|null
     */
    private function byRole(array $list, string $role): ?array
    {
        foreach ($list as $mailbox) {
            if (($mailbox['role'] ?? null) === $role) {
                return $mailbox;
            }
        }

        return null;
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private function jmapCall(string $method, array $args): array
    {
        $first = $this->jmap([[$method, $args, 'c']])->json('methodResponses.0');
        if (($first[0] ?? null) !== $method) {
            throw new \RuntimeException('contract: '.$method.' answered '.(is_string($first[1]['type'] ?? null) ? $first[1]['type'] : 'error'));
        }
        $this->assertSetSucceeded($method, $first[1]);

        return $first[1];
    }

    /** @param  array<string, mixed>  $response */
    private function assertSetSucceeded(string $method, array $response): void
    {
        foreach (['notCreated', 'notUpdated', 'notDestroyed'] as $key) {
            if (! empty($response[$key])) {
                $types = array_map(fn ($e): string => is_string($e['type'] ?? null) ? $e['type'] : 'error', array_values((array) $response[$key]));

                throw new \RuntimeException('contract: '.$method.' '.$key.' '.implode(',', $types));
            }
        }
    }

    /** @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls */
    private function jmap(array $calls): TestResponse
    {
        return $this->withBearer($this->token)->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::MAIL_IETF, JmapCapabilities::SUBMISSION],
            'methodCalls' => $calls,
        ]);
    }
}
