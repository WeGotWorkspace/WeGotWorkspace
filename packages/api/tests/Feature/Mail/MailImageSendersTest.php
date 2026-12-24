<?php

declare(strict_types=1);

namespace Tests\Feature\Mail;

use App\Http\Controllers\Api\V1\Mail\MailImageSendersController;
use App\Models\MailImageSender;
use App\Services\Admin\AdminUserProvisionerService;
use Tests\Support\WgwDatabaseTestCase;

/** "Always from this sender" (#401): the caller's own list of senders whose remote images load. */
final class MailImageSendersTest extends WgwDatabaseTestCase
{
    /** @var array<string, string> */
    private array $tokens = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->configureWgwJwtKeys();
        $this->seedWgwUser('alice', displayName: 'Alice');
        $this->seedWgwUser('bob', displayName: 'Bob');
    }

    public function test_a_sender_is_added_once_in_lower_case_and_listed(): void
    {
        $first = $this->asUser('alice')->postJson('/api/v1/mail/image-senders', ['address' => ' News@Example.org '])
            ->assertOk()->json();
        $this->assertSame('news@example.org', $first['address']);
        // The same sender again is the same row, from any device.
        $again = $this->asUser('alice')->postJson('/api/v1/mail/image-senders', ['address' => 'news@example.org'])
            ->assertOk()->json();
        $this->assertSame($first['id'], $again['id']);
        $this->asUser('alice')->postJson('/api/v1/mail/image-senders', ['address' => 'a@example.org'])->assertOk();

        $this->asUser('alice')->getJson('/api/v1/mail/image-senders')
            ->assertOk()
            ->assertExactJson(['senders' => [
                ['id' => $this->idOf('alice', 'a@example.org'), 'address' => 'a@example.org'],
                ['id' => $first['id'], 'address' => 'news@example.org'],
            ]]);
    }

    public function test_each_user_has_their_own_list(): void
    {
        $alice = $this->asUser('alice')->postJson('/api/v1/mail/image-senders', ['address' => 'news@example.org'])->json();

        $this->asUser('bob')->getJson('/api/v1/mail/image-senders')->assertOk()->assertExactJson(['senders' => []]);
        // Bob cannot remove Alice's row: the answer is the same, and her row stays.
        $this->asUser('bob')->deleteJson('/api/v1/mail/image-senders/'.$alice['id'])->assertNoContent();
        $this->assertSame(1, MailImageSender::query()->where('username', 'alice')->count());

        // A path id that is not all digits is not coerced: "12abc" must not remove row 12.
        $this->asUser('alice')->deleteJson('/api/v1/mail/image-senders/'.$alice['id'].'abc')->assertNoContent();
        $this->assertSame(1, MailImageSender::query()->where('username', 'alice')->count());

        $this->asUser('alice')->deleteJson('/api/v1/mail/image-senders/'.$alice['id'])->assertNoContent();
        $this->assertSame(0, MailImageSender::query()->where('username', 'alice')->count());
    }

    public function test_only_an_email_address_is_taken(): void
    {
        foreach (['', 'not an address', ['x@example.org'], str_repeat('a', 250).'@example.org'] as $address) {
            $this->asUser('alice')->postJson('/api/v1/mail/image-senders', ['address' => $address])
                ->assertStatus(422)
                ->assertJsonPath('code', 'invalidProperties');
        }
        $this->assertSame(0, MailImageSender::query()->count());
    }

    public function test_the_list_is_capped(): void
    {
        $rows = [];
        for ($i = 0; $i < MailImageSendersController::MAX_SENDERS; $i++) {
            $rows[] = ['username' => 'alice', 'address' => "s{$i}@example.org", 'created_at' => 1];
        }
        foreach (array_chunk($rows, 200) as $chunk) {
            MailImageSender::query()->insert($chunk);
        }

        $this->asUser('alice')->postJson('/api/v1/mail/image-senders', ['address' => 'one-more@example.org'])
            ->assertStatus(422)
            ->assertJsonPath('code', 'limit_reached');
        // A sender already on the list is still fine.
        $this->asUser('alice')->postJson('/api/v1/mail/image-senders', ['address' => 's1@example.org'])->assertOk();
    }

    public function test_signed_out_is_refused_and_a_deleted_user_leaves_no_list(): void
    {
        $this->getJson('/api/v1/mail/image-senders')->assertStatus(401);
        $this->asUser('alice')->postJson('/api/v1/mail/image-senders', ['address' => 'news@example.org'])->assertOk();

        app(AdminUserProvisionerService::class)->delete('alice');

        $this->assertSame(0, MailImageSender::query()->where('username', 'alice')->count());
    }

    private function idOf(string $username, string $address): string
    {
        return (string) MailImageSender::query()->where('username', $username)->where('address', $address)->value('id');
    }

    private function asUser(string $username): static
    {
        $this->tokens[$username] ??= $this->issueBearerTokenFor($username);

        return $this->withBearer($this->tokens[$username]);
    }
}
