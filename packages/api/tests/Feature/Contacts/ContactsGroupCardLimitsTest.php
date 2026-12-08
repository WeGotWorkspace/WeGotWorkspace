<?php

declare(strict_types=1);

namespace Tests\Feature\Contacts;

use App\Exceptions\ApiHttpException;
use App\Services\Contacts\ContactCardRepository;
use App\Services\VObject\VObjectPayloadGuard;
use App\Support\WgwSettings;
use Illuminate\Support\Str;
use Illuminate\Testing\TestResponse;
use Tests\Support\ContactsTestFixtures;
use Tests\Support\WgwDatabaseTestCase;
use Tests\Support\WgwInstallFixture;
use Tests\Support\WgwTestDisks;

/**
 * A real Apple export has one group card with every contact as a member line
 * (17,478 in the evidence, 1.29 MB). Group cards get their own limits; every
 * other card keeps the 2 MiB / 512 property caps (#2388).
 */
final class ContactsGroupCardLimitsTest extends WgwDatabaseTestCase
{
    use ContactsTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpContactsFixtures();
    }

    public function test_a_20000_member_group_imports_and_round_trips_over_jmap_and_carddav(): void
    {
        $this->bootDavInstall();
        $uid = 'urn:uuid:'.Str::uuid()->toString();
        $vcard = self::groupVcard($uid, 20_000);
        $result = app(ContactCardRepository::class)->importVcards('bob', $vcard, 'default');

        $this->assertSame([], $result['errors']);
        $this->assertCount(1, $result['list']);
        $this->assertSame('group', $result['list'][0]['kind']);
        $this->assertCount(20_000, $result['list'][0]['members']);

        $cardId = (string) $result['list'][0]['id'];
        $this->assertCount(20_000, $this->jmapGetContactCard($cardId)['members']);

        $dav = $this->davAsBob('GET', '/addressbooks/bob/default/'.$cardId.'.vcf', '');
        $dav->assertOk();
        $this->assertSame(20_000, substr_count((string) $dav->getContent(), 'X-ADDRESSBOOKSERVER-MEMBER'));
    }

    public function test_carddav_put_of_a_20000_member_group_is_stored_and_reads_back(): void
    {
        $this->bootDavInstall();
        $uid = 'urn:uuid:'.Str::uuid()->toString();

        $put = $this->davAsBob('PUT', '/addressbooks/bob/default/bigroup.vcf', self::groupVcard($uid, 20_000));

        $this->assertContains($put->getStatusCode(), [201, 204], (string) $put->getContent());
        $this->assertCount(20_000, $this->jmapGetContactCard('bigroup')['members']);
    }

    public function test_jmap_create_of_a_20000_member_group_is_stored(): void
    {
        $members = [];
        for ($i = 0; $i < 20_000; $i++) {
            $members[Str::uuid()->toString()] = true;
        }

        $cardId = $this->jmapCreateContactCard([
            'uid' => 'urn:uuid:'.Str::uuid()->toString(),
            'kind' => 'group',
            'addressBookIds' => ['default' => true],
            'name' => ['full' => 'Everyone'],
            'members' => $members,
        ]);

        $this->assertCount(20_000, $this->jmapGetContactCard($cardId)['members']);
    }

    public function test_a_2_mib_card_goes_through_contact_card_set(): void
    {
        // Above the old maxSizeRequest (2,000,000); vCard folding adds ~4%, so it stays under the 2 MiB cap.
        $note = str_repeat('x', 2_000_500);

        $cardId = $this->jmapCreateContactCard([
            'uid' => 'urn:uuid:'.Str::uuid()->toString(),
            'addressBookIds' => ['default' => true],
            'name' => ['full' => 'Heavy'],
            'notes' => ['550e8400-e29b-41d4-a716-446655440099' => ['note' => $note]],
        ]);

        $this->assertSame(2_000_500, strlen((string) array_values($this->jmapGetContactCard($cardId)['notes'])[0]['note']));
    }

    public function test_a_group_of_70000_members_beyond_2_mib_goes_through_contact_card_set(): void
    {
        $members = [];
        for ($i = 0; $i < 70_000; $i++) {
            $members[Str::uuid()->toString()] = true;
        }

        $cardId = $this->jmapCreateContactCard([
            'uid' => 'urn:uuid:'.Str::uuid()->toString(),
            'kind' => 'group',
            'addressBookIds' => ['default' => true],
            'name' => ['full' => 'Everyone'],
            'members' => $members,
        ]);

        $this->assertCount(70_000, $this->jmapGetContactCard($cardId)['members']);
    }

    public function test_a_request_above_the_advertised_max_size_request_is_a_typed_limit_error(): void
    {
        config(['wgw.jmap.max_size_request' => 1_000]);

        $this->jmapContacts([['Core/echo', ['pad' => str_repeat('x', 2_000)], 'c0']])
            ->assertStatus(400)
            ->assertJsonPath('type', 'urn:ietf:params:jmap:error:limit')
            ->assertJsonPath('limit', 'maxSizeRequest');
    }

    public function test_a_non_group_card_of_600_kib_is_accepted_and_just_above_2_mib_answers_413(): void
    {
        $this->bootDavInstall();
        $tail = "\r\nEND:VCARD\r\n";
        $card = function (int $total) use ($tail): string {
            $head = "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:urn:uuid:".Str::uuid()."\r\nFN:Heavy\r\nNOTE:";

            return $head.str_repeat('x', $total - strlen($head) - strlen($tail)).$tail;
        };

        $this->assertSame([], $this->importErrors($card(600 * 1024)));
        // The exact boundary is accepted over CardDAV and stored.
        $boundary = $card(VObjectPayloadGuard::MAX_VCARD_BYTES);
        $this->assertSame(VObjectPayloadGuard::MAX_VCARD_BYTES, strlen($boundary));
        $put = $this->davAsBob('PUT', '/addressbooks/bob/default/boundary.vcf', $boundary);
        $this->assertContains($put->getStatusCode(), [201, 204], substr((string) $put->getContent(), 0, 400));

        $over = $this->davAsBob('PUT', '/addressbooks/bob/default/over.vcf', $card(VObjectPayloadGuard::MAX_VCARD_BYTES + 1));
        $this->assertNotContains($over->getStatusCode(), [201, 204]);
        // The import splits cards with LF endings (one byte less per line), so it gets a margin over the CRLF boundary.
        $this->assertSame('payload_too_large', $this->importErrors($card(VObjectPayloadGuard::MAX_VCARD_BYTES + 64))[0]['code'] ?? null);
    }

    public function test_a_non_group_card_with_600_properties_still_answers_400_too_complex(): void
    {
        $lines = '';
        for ($i = 0; $i < 600; $i++) {
            $lines .= "X-LINE-{$i}:v\r\n";
        }
        $vcard = "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:urn:uuid:".Str::uuid()."\r\nFN:Busy\r\n{$lines}END:VCARD\r\n";

        $this->assertSame('payload_too_complex', $this->importErrors($vcard)[0]['code'] ?? null);
    }

    public function test_a_group_above_4_mib_gets_the_normal_413_with_the_typed_error(): void
    {
        $this->bootDavInstall();
        $vcard = self::groupVcard('urn:uuid:'.Str::uuid(), 70_000);
        $this->assertGreaterThan(VObjectPayloadGuard::MAX_GROUP_VCARD_BYTES, strlen($vcard));

        $this->assertSame('payload_too_large', $this->importErrors($vcard)[0]['code'] ?? null);
    }

    public function test_a_group_with_600_ordinary_properties_is_still_too_complex(): void
    {
        $lines = '';
        for ($i = 0; $i < 600; $i++) {
            $lines .= "X-LINE-{$i}:v\r\n";
        }
        $vcard = "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:urn:uuid:".Str::uuid()."\r\nFN:Team\r\nX-ADDRESSBOOKSERVER-KIND:group\r\n{$lines}END:VCARD\r\n";

        $this->assertSame('payload_too_complex', $this->importErrors($vcard)[0]['code'] ?? null);
    }

    public function test_a_2_mib_card_of_400k_properties_is_rejected_before_the_parse_allocates(): void
    {
        $vcard = "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:urn:uuid:".Str::uuid()."\r\nFN:Dense\r\n"
            .str_repeat("X:y\r\n", 400_000)."END:VCARD\r\n";
        $this->assertLessThanOrEqual(VObjectPayloadGuard::MAX_VCARD_BYTES, strlen($vcard));

        $this->assertParseStaysBounded($vcard);
    }

    public function test_a_group_card_of_400k_member_lines_is_rejected_before_the_parse_allocates(): void
    {
        $vcard = "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:urn:uuid:".Str::uuid()."\r\nFN:Huge\r\nKIND:group\r\n"
            .str_repeat("MEMBER:x\r\n", 400_000)."END:VCARD\r\n";
        $this->assertLessThanOrEqual(VObjectPayloadGuard::MAX_GROUP_VCARD_BYTES, strlen($vcard));

        $this->assertParseStaysBounded($vcard);
    }

    public function test_a_line_of_a_million_comma_parameter_values_is_rejected_before_the_parse(): void
    {
        $this->assertParseStaysBounded($this->ordinaryCardWith('X;A=a'.str_repeat(',a', 1_000_000)."\r\n"));
    }

    public function test_a_text_value_of_a_million_commas_is_rejected_before_the_parse(): void
    {
        $this->assertParseStaysBounded($this->ordinaryCardWith('X:'.str_repeat('a,', 1_000_000)."\r\n"));
    }

    public function test_a_structured_value_of_a_million_semicolons_is_rejected_before_the_parse(): void
    {
        $this->assertParseStaysBounded($this->ordinaryCardWith('N:'.str_repeat('a;', 1_000_000)."\r\n"));
    }

    public function test_a_quoted_colon_does_not_hide_the_value_delimiters(): void
    {
        $this->assertParseStaysBounded($this->ordinaryCardWith('X;Q="a:b":'.str_repeat('a,', 1_000_000)."\r\n"));
    }

    public function test_a_group_url_of_two_million_escaped_colons_is_rejected_before_the_parse(): void
    {
        $vcard = "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:urn:uuid:".Str::uuid()."\r\nFN:Huge\r\nKIND:group\r\nURL:"
            .str_repeat('\\:', 2_000_000)."\r\nEND:VCARD\r\n";
        $this->assertLessThanOrEqual(VObjectPayloadGuard::MAX_GROUP_VCARD_BYTES, strlen($vcard));

        $this->assertParseStaysBounded($vcard);
    }

    public function test_a_quoted_printable_value_behind_a_quoted_colon_is_rejected_before_the_parse(): void
    {
        $this->assertParseStaysBounded($this->groupCardWith('X;ENCODING=QUOTED-PRINTABLE;Q="a:'.str_repeat(';', 4_100_000)."\":v\r\n"));
    }

    public function test_quoted_printable_continuation_lines_of_semicolons_are_rejected_before_the_parse(): void
    {
        $this->assertParseStaysBounded($this->groupCardWith("X;ENCODING=QUOTED-PRINTABLE:x=\r\n".str_repeat(';', 4_000_000)."\r\n"));
        $this->assertParseStaysBounded($this->groupCardWith("X;ENCODING=QUOTED-PRINTABLE:x=\r\n".str_repeat(';', 4_000_000).":v\r\n"));
    }

    public function test_encoded_semicolons_in_a_quoted_printable_value_are_rejected_before_the_parse(): void
    {
        $this->assertParseStaysBounded($this->groupCardWith('X;ENCODING=QUOTED-PRINTABLE:'.str_repeat('=3B', 1_370_000)."\r\n"));
    }

    public function test_a_quoted_printable_note_with_a_few_encoded_semicolons_still_parses(): void
    {
        $vcard = $this->ordinaryCardWith("NOTE;ENCODING=QUOTED-PRINTABLE:a=3Bb=3Bc\r\n");

        $this->assertSame('a;b;c', (string) (new VObjectPayloadGuard)->readVCard($vcard)->NOTE);
    }

    public function test_a_note_with_20k_commas_still_parses(): void
    {
        $vcard = $this->ordinaryCardWith('NOTE:'.str_repeat('a, ', 20_000)."\r\n");

        $this->assertSame(20_000, substr_count((string) (new VObjectPayloadGuard)->readVCard($vcard)->NOTE, ','));
    }

    public function test_a_line_of_500k_parameters_is_rejected_before_the_parse(): void
    {
        $this->assertParseStaysBounded($this->ordinaryCardWith('X'.str_repeat(';a=b', 500_000)."\r\n"));
    }

    public function test_a_quoted_colon_does_not_hide_the_parameters_after_it(): void
    {
        $this->assertParseStaysBounded($this->ordinaryCardWith('X;Q="a:b"'.str_repeat(';a=b', 500_000).":v\r\n"));
    }

    public function test_a_bare_cr_in_the_head_does_not_hide_the_parameters(): void
    {
        $this->assertParseStaysBounded($this->ordinaryCardWith("X\r".str_repeat(';a=b', 500_000).":v\r\n"));
    }

    public function test_an_unclosed_quote_does_not_hide_the_parameters(): void
    {
        $this->assertParseStaysBounded($this->ordinaryCardWith('X;Q="'.str_repeat(';a=b', 500_000).":v\r\n"));
    }

    public function test_folds_with_an_extra_cr_do_not_hide_the_parameters(): void
    {
        $this->assertParseStaysBounded($this->ordinaryCardWith('X;a=b'.str_repeat("\r\r\n ;a=b", 240_000).":v\r\n"));
    }

    public function test_a_quote_pairing_that_differs_from_sabre_does_not_hide_the_parameters(): void
    {
        $this->assertParseStaysBounded($this->ordinaryCardWith('X;a"b;Q=":"'.str_repeat(';a=b', 500_000).":v\r\n"));
    }

    public function test_a_group_of_100k_member_lines_with_parameters_is_rejected_before_the_parse(): void
    {
        $vcard = "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:urn:uuid:".Str::uuid()."\r\nFN:Huge\r\nKIND:group\r\n"
            .str_repeat("MEMBER;A=b;C=d;E=f;G=h:x\r\n", 100_000)."END:VCARD\r\n";
        $this->assertLessThanOrEqual(VObjectPayloadGuard::MAX_GROUP_VCARD_BYTES, strlen($vcard));

        $this->assertParseStaysBounded($vcard);
    }

    public function test_a_group_of_100k_member_lines_with_a_parameter_and_no_colon_is_rejected_before_the_parse(): void
    {
        $vcard = "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:urn:uuid:".Str::uuid()."\r\nFN:Huge\r\nKIND:group\r\n"
            .str_repeat('MEMBER;'.str_repeat('A', 28).";\r\n", 100_000)."END:VCARD\r\n";
        $this->assertLessThanOrEqual(VObjectPayloadGuard::MAX_GROUP_VCARD_BYTES, strlen($vcard));

        $this->assertParseStaysBounded($vcard);
    }

    private function groupCardWith(string $lines): string
    {
        $vcard = "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:urn:uuid:".Str::uuid()."\r\nFN:Huge\r\nKIND:group\r\nX-ADDRESSBOOKSERVER-KIND:group\r\n"
            .$lines."END:VCARD\r\n";
        $this->assertLessThanOrEqual(VObjectPayloadGuard::MAX_GROUP_VCARD_BYTES, strlen($vcard));

        return $vcard;
    }

    private function ordinaryCardWith(string $line): string
    {
        $vcard = "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:urn:uuid:".Str::uuid()."\r\nFN:Dense\r\n{$line}END:VCARD\r\n";
        $this->assertLessThanOrEqual(VObjectPayloadGuard::MAX_VCARD_BYTES, strlen($vcard));

        return $vcard;
    }

    private function assertParseStaysBounded(string $vcard): void
    {
        memory_reset_peak_usage();
        $before = memory_get_peak_usage();
        try {
            (new VObjectPayloadGuard)->readVCard($vcard);
            $this->fail('Expected payload_too_complex.');
        } catch (ApiHttpException $e) {
            $this->assertSame('payload_too_complex', $e->errorCode());
        }
        $this->assertLessThan(64 * 1024 * 1024, memory_get_peak_usage() - $before);
    }

    /**
     * Found in a real export: a raw line break inside an EMAIL value. The
     * unfolded line after it has no colon, so the Mimedir parser rejects the
     * card. The import reports that card by index and still imports its siblings.
     */
    public function test_a_raw_newline_inside_an_email_value_is_a_visible_error_and_siblings_still_import(): void
    {
        $broken = "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:urn:uuid:".Str::uuid()."\r\nFN:Broken\r\nEMAIL:first@example.com\nsecond@example.com\r\nEND:VCARD\r\n";
        $fine = "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:urn:uuid:".Str::uuid()."\r\nFN:Fine\r\nEND:VCARD\r\n";

        $result = app(ContactCardRepository::class)->importVcards('bob', $broken.$fine, 'default');

        $this->assertSame(['Fine'], array_map(static fn (array $card): string => $card['name']['full'], $result['list']));
        $this->assertCount(1, $result['errors']);
        $this->assertSame(0, $result['errors'][0]['index']);
        $this->assertSame('bad_request', $result['errors'][0]['code']);
    }

    /** The same text with the line break escaped is a valid card; EMAIL and TEL keep both lines, URL keeps the escape as written. */
    public function test_an_escaped_newline_in_email_tel_and_url_values_survives_import_and_get(): void
    {
        $vcard = "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:urn:uuid:".Str::uuid()."\r\nFN:Escaped\r\n"
            ."EMAIL:first@example.com\\nsecond@example.com\r\nTEL:+31 20 555 0100\\n+31 20 555 0101\r\nURL:https://example.com/a\\nhttps://example.com/b\r\nEND:VCARD\r\n";

        $result = app(ContactCardRepository::class)->importVcards('bob', $vcard, 'default');

        $this->assertSame([], $result['errors']);
        $card = $this->jmapGetContactCard((string) $result['list'][0]['id']);
        $this->assertStringContainsString("\n", (string) array_values($card['emails'])[0]['address']);
        $this->assertStringContainsString("\n", (string) array_values($card['phones'])[0]['number']);
        // URL is a URI value: vCard does not unescape it, so the escape stays as written and nothing is lost.
        $this->assertSame('https://example.com/a\\nhttps://example.com/b', array_values($card['links'])[0]['uri']);
    }

    /**
     * @return list<array<string, mixed>>
     */
    private function importErrors(string $vcard): array
    {
        try {
            return app(ContactCardRepository::class)->importVcards('bob', $vcard, 'default')['errors'];
        } catch (ApiHttpException $e) {
            return [['code' => $e->errorCode()]];
        }
    }

    public static function groupVcard(string $uid, int $members): string
    {
        $lines = ['BEGIN:VCARD', 'VERSION:3.0', 'UID:'.$uid, 'FN:Everyone', 'N:Everyone;;;;', 'X-ADDRESSBOOKSERVER-KIND:group'];
        for ($i = 0; $i < $members; $i++) {
            $lines[] = 'X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:'.Str::uuid()->toString();
        }
        $lines[] = 'END:VCARD';

        return implode("\r\n", $lines)."\r\n";
    }

    private function davAsBob(string $method, string $path, string $body): TestResponse
    {
        return $this->call($method, $path, [], [], [], [
            'HTTP_AUTHORIZATION' => 'Basic '.base64_encode('bob:secret'),
            'CONTENT_TYPE' => 'text/vcard; charset=utf-8',
        ], $body);
    }

    private function bootDavInstall(): void
    {
        $installRoot = sys_get_temp_dir().'/wgw-group-limits-'.uniqid('', true);
        mkdir($installRoot, 0775, true);
        file_put_contents($installRoot.'/index.php', "<?php\n");
        $dataDir = $installRoot.'/wgw-content';
        mkdir($dataDir.'/files/users/bob', 0775, true);
        mkdir($dataDir.'/files/groups', 0775, true);
        WgwInstallFixture::bindInstallRoot($installRoot, $dataDir);
        WgwInstallFixture::markInstalled($installRoot, $dataDir);
        config(['wgw.install_root' => $installRoot, 'wgw.data_dir' => $dataDir]);
        WgwInstallFixture::forgetInstallBindings();
        WgwInstallFixture::purgeDatabaseConnection();
        $this->setAppSetting(WgwSettings::BROWSER_PLUGIN, false);
        WgwTestDisks::refresh($dataDir);
        $this->setUpContactsFixtures();
    }
}
