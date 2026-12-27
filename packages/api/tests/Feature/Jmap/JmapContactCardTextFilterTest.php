<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Services\Jmap\JmapCapabilities;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\ContactsTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The `text` condition on ContactCard/query (RFC 9610, #3087): a match in
 * the name, nickname, an email address, a phone number or an organisation,
 * ignoring case and accents. Notes and addresses are not searched.
 */
final class JmapContactCardTextFilterTest extends WgwDatabaseTestCase
{
    use ContactsTestFixtures;

    /** @var array<string, string> */
    private array $ids;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpContactsFixtures();

        $this->ids = [
            'zoe' => $this->seedCardViaPdo('bob', 'zoe.vcf', $this->vcard([
                'UID:urn:uuid:zoe', 'FN:Zoë Müller', 'N:Müller;Zoë;;;', 'NICKNAME:Zozo',
                'EMAIL;TYPE=work:zoe@Example.org', 'TEL;TYPE=cell:+31 6 1234 5678', 'ORG:Brød & Co;Sales',
                'NOTE:likes hiking', 'ADR;TYPE=home:;;Keizersgracht 1;Amsterdam;;1015;NL',
            ])),
            'john' => $this->seedCardViaPdo('bob', 'john.vcf', $this->vcard([
                'UID:urn:uuid:john', 'FN:John Doe', 'EMAIL:john_doe@example.net', 'ORG:100% Pure!',
            ])),
            'jan' => $this->seedCardViaPdo('bob', 'jan.vcf', $this->vcard([
                'UID:urn:uuid:jan', 'FN:Jan de Vries', 'EMAIL:jan@vries.nl', 'TEL:020-555 0100',
            ])),
            'acme' => $this->seedCardViaPdo('bob', 'acme.vcf', $this->vcard([
                'UID:urn:uuid:acme', 'FN:Acme', 'ORG:Acme', 'X-ABSHOWAS:COMPANY',
            ])),
        ];
    }

    /**
     * @return array<string, array{0: string, 1: list<string>}>
     */
    public static function searches(): array
    {
        return [
            'name without accents' => ['zoe muller', ['zoe']],
            'name with other case and accents' => ['MÜLLER', ['zoe']],
            'nickname' => ['zozo', ['zoe']],
            'part of an email address' => ['example.org', ['zoe']],
            'organisation' => ['brod', ['zoe']],
            'organisation unit' => ['sales', ['zoe']],
            'phone as written' => ['1234 5678', ['zoe']],
            'phone digits only' => ['0205550100', ['jan']],
            'phone digits of a written number' => ['5550100', ['jan']],
            'phone with other punctuation' => ['+31612345678', ['zoe']],
            'organisation card' => ['acme', ['acme']],
            'a note is not searched' => ['hiking', []],
            'an address is not searched' => ['keizersgracht', []],
            'an underscore in an email address' => ['john_doe', ['john']],
            'an underscore matches only itself' => ['j_hn', []],
            'a percent sign' => ['100%', ['john']],
            'an exclamation mark' => ['pure!', ['john']],
            'no match' => ['nobody', []],
        ];
    }

    /**
     * @param  list<string>  $expected
     */
    #[DataProvider('searches')]
    public function test_text_matches_name_email_phone_and_organisation(string $text, array $expected): void
    {
        $ids = $this->query(['text' => $text])['ids'];

        $this->assertEqualsCanonicalizing(array_map(fn (string $key): string => $this->ids[$key], $expected), $ids);
    }

    public function test_a_card_changed_after_a_query_is_found_by_its_new_text(): void
    {
        $this->assertSame([], $this->query(['text' => 'janssen'])['ids']);

        $this->updateCardViaPdo('bob', 'jan.vcf', $this->vcard(['UID:urn:uuid:jan', 'FN:Jan Janssen']));

        $this->assertSame([$this->ids['jan']], $this->query(['text' => 'janssen'])['ids']);
        $this->assertSame([], $this->query(['text' => 'vries'])['ids']);
    }

    public function test_text_combines_with_kind_and_the_address_book(): void
    {
        $this->assertSame([$this->ids['acme']], $this->query(['text' => 'acme', 'kind' => 'org', 'inAddressBook' => 'default'])['ids']);
        $this->assertSame([], $this->query(['text' => 'acme', 'kind' => 'individual'])['ids']);
    }

    public function test_like_wildcards_in_the_text_match_themselves(): void
    {
        $this->assertSame(['john'], $this->query(['text' => '%'])['ids']);
        $this->assertSame([], $this->query(['text' => 'j_n'])['ids']);
    }

    public function test_text_must_be_a_non_empty_string(): void
    {
        foreach (['', '   ', 42] as $text) {
            $this->jmap([['ContactCard/query', ['accountId' => 'bob', 'filter' => ['text' => $text]], 'q']])
                ->assertOk()
                ->assertJsonPath('methodResponses.0.0', 'error')
                ->assertJsonPath('methodResponses.0.1.type', 'invalidArguments');
        }
    }

    /**
     * @param  array<string, mixed>  $filter
     * @return array<string, mixed>
     */
    private function query(array $filter): array
    {
        return $this->jmap([['ContactCard/query', ['accountId' => 'bob', 'filter' => $filter], 'q']])
            ->assertOk()
            ->assertJsonPath('methodResponses.0.0', 'ContactCard/query')
            ->json('methodResponses.0.1');
    }

    /**
     * @param  list<string>  $lines
     */
    private function vcard(array $lines): string
    {
        return "BEGIN:VCARD\r\nVERSION:4.0\r\n".implode("\r\n", $lines)."\r\nEND:VCARD\r\n";
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $methodCalls
     */
    private function jmap(array $methodCalls): TestResponse
    {
        return $this->withBearer($this->userBearerToken())->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::CONTACTS],
            'methodCalls' => $methodCalls,
        ]);
    }
}
