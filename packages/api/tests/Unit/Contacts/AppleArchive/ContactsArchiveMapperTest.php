<?php

declare(strict_types=1);

namespace Tests\Unit\Contacts\AppleArchive;

use App\Services\AppleArchive\AppleArchive;
use App\Services\AppleArchive\AppleSource;
use App\Services\AppleArchive\MappedItem;
use App\Services\Contacts\AppleArchive\ContactsArchiveMapper;
use App\Services\Contacts\AppleArchive\ConversionReport;
use PHPUnit\Framework\TestCase;
use Sabre\VObject\Reader;
use Tests\Support\AppleArchive\AbbuFixture;

final class ContactsArchiveMapperTest extends TestCase
{
    private string $dir;

    private int $day;

    protected function setUp(): void
    {
        $this->dir = sys_get_temp_dir().'/wgw-map-'.bin2hex(random_bytes(6));
        mkdir($this->dir, 0700, true);
        $this->day = 0;
    }

    protected function tearDown(): void
    {
        exec('rm -rf '.escapeshellarg($this->dir));
    }

    private function fixture(int $shift = 0): AbbuFixture
    {
        return new AbbuFixture($this->dir.'/src'.(++$this->day).'/AddressBook-v22.abcddb', shift: $shift);
    }

    /**
     * Zips the fixture (plus external photo files) and returns the archive and source.
     *
     * @param  array<string, string>  $external  uuid => bytes
     * @return array{0: AppleArchive, 1: AppleSource}
     */
    private function open(AbbuFixture $fixture, ContactsArchiveMapper $mapper, array $external = []): array
    {
        $files = $fixture->archiveFiles('Sources/SRC-1/', $this->dir.'/c'.$this->day);
        foreach ($external as $uuid => $bytes) {
            $files['Sources/SRC-1/.AddressBook-v22_SUPPORT/_EXTERNAL_DATA/'.$uuid] = 'bytes:'.$bytes;
        }
        $archive = AppleArchive::extract(AbbuFixture::zip($this->dir.'/a'.$this->day.'.zip', $files), $this->dir.'/out'.$this->day, $mapper);
        $source = $archive->source('SRC-1');
        $this->assertNotNull($source);

        return [$archive, $source];
    }

    /**
     * Converts the whole source.
     *
     * @param  array<string, string>  $external
     * @return array{items: list<MappedItem>, report: array<string, mixed>, counters: array<string, int>, text: string}
     */
    private function convert(AbbuFixture $fixture, ?ContactsArchiveMapper $mapper = null, array $external = [], int $limit = 100): array
    {
        $mapper ??= new ContactsArchiveMapper(cardCap: 2_097_152, groupCap: 4_194_304);
        [$archive, $source] = $this->open($fixture, $mapper, $external);
        $summary = $mapper->summarize($archive->open($source), $source);
        $report = new ConversionReport(['contacts.in_file' => $summary?->items ?? 0, 'groups.in_file' => $summary?->groups ?? 0]);
        $db = $archive->open($source);
        $cursor = null;
        $items = [];
        do {
            $batch = $mapper->map($db, $source, $cursor, $limit);
            $report->add($batch->counters);
            array_push($items, ...$batch->items);
            $cursor = $batch->nextCursor;
        } while ($cursor !== null);

        return ['items' => $items, 'report' => $report->toArray(false), 'counters' => $report->counters(), 'text' => implode('', array_map(static fn ($i): string => $i->text, $items))];
    }

    private function assertAllCardsParseClean(string $text, int $expected): void
    {
        $cards = preg_split('/(?<=END:VCARD\r\n)/', rtrim($text), -1, PREG_SPLIT_NO_EMPTY);
        $this->assertCount($expected, $cards);
        foreach ($cards as $card) {
            $vcard = Reader::read($card);
            $this->assertSame([], array_map(static fn ($w): string => $w['message'], $vcard->validate()), 'vCard validation warnings');
        }
    }

    public function test_core_fields_labels_and_value_escaping(): void
    {
        $f = $this->fixture();
        $f->contact(
            ['ZFIRSTNAME' => 'Jan', 'ZMIDDLENAME' => 'van', 'ZLASTNAME' => 'Berg', 'ZTITLE' => 'Dr', 'ZSUFFIX' => 'Jr', 'ZNICKNAME' => 'JB', 'ZORGANIZATION' => 'Acme; Inc', 'ZDEPARTMENT' => 'R,D', 'ZJOBTITLE' => 'CTO', 'ZMAIDENNAME' => 'Dijk', 'ZPHONETICFIRSTNAME' => 'Yan', 'ZPHONETICLASTNAME' => 'Berkh', 'ZPHONETICORGANIZATION' => 'Akmee'],
            [
                'ZABCDEMAILADDRESS' => [['ZADDRESS' => 'jan@example.com', 'ZLABEL' => '_$!<Home>!$_'], ['ZADDRESS' => 'work@example.com', 'ZLABEL' => 'My custom']],
                'ZABCDPHONENUMBER' => [['ZFULLNUMBER' => '+31 6 1', 'ZLABEL' => '_$!<Mobile>!$_'], ['ZFULLNUMBER' => '+31 20 1', 'ZLABEL' => '_$!<Main>!$_']],
                'ZABCDURLADDRESS' => [['ZURL' => 'https://example.com/a,b;c', 'ZLABEL' => '_$!<HomePage>!$_']],
                'ZABCDPOSTALADDRESS' => [['ZSTREET' => "Kade 1\nHuis 2", 'ZCITY' => 'Utrecht', 'ZSTATE' => 'UT', 'ZZIPCODE' => '3511', 'ZCOUNTRYNAME' => 'Netherlands', 'ZCOUNTRYCODE' => 'NL', 'ZLABEL' => '_$!<Work>!$_']],
                'ZABCDRELATEDNAME' => [['ZNAME' => 'Piet', 'ZLABEL' => '_$!<Spouse>!$_']],
                'ZABCDSOCIALPROFILE' => [['ZURLSTRING' => 'https://social.example/jan', 'ZSERVICENAME' => 'Mastodon']],
                'ZABCDNOTE' => [['ZTEXT' => "Line one\nLine two; with, punctuation"]],
            ],
        );
        $out = $this->convert($f);
        $text = $out['text'];

        $this->assertAllCardsParseClean($text, 1);
        $this->assertStringContainsString("N:Berg;Jan;van;Dr;Jr\r\n", $text);
        $this->assertStringContainsString("FN:Jan van Berg\r\n", $text);
        $this->assertStringContainsString('ORG:Acme\; Inc;R\\,D', $text);
        $this->assertStringContainsString('X-PHONETIC-FIRST-NAME:Yan', $text);
        $this->assertStringContainsString('X-MAIDENNAME:Dijk', $text);
        $this->assertStringContainsString('EMAIL;TYPE=HOME;TYPE=INTERNET:jan@example.com', $text);
        $this->assertMatchesRegularExpression('/item\d\.EMAIL;TYPE=INTERNET:work@example\.com/', $text);
        $this->assertStringContainsString('X-ABLabel:My custom', $text);
        $this->assertStringContainsString('TEL;TYPE=CELL:+31 6 1', $text);
        $this->assertStringContainsString('X-ABLabel:Main', $text);
        $this->assertStringContainsString('https://example.com/a,b;c', $text);
        $this->assertStringContainsString('ADR;TYPE=WORK:;;Kade 1\\nHuis 2;Utrecht;UT;3511;Netherlands', str_replace('item4.', '', $text));
        $this->assertStringContainsString('X-ABRELATEDNAMES:Piet', $text);
        $this->assertStringContainsString('NOTE:Line one\\nLine two\; with\\, punctuation', $text);
        $this->assertSame([], $out['report']['cardsFailed']);
    }

    public function test_every_property_value_is_escaped_so_one_value_can_never_break_a_card(): void
    {
        $nasty = "bad\r\nvalue\nBEGIN:VCARD\x00\x07\x1F\u{2028}end \xC3\x28 ;,\\";
        $f = $this->fixture();
        $f->contact(
            ['ZFIRSTNAME' => $nasty, 'ZLASTNAME' => $nasty, 'ZMIDDLENAME' => $nasty, 'ZTITLE' => $nasty, 'ZSUFFIX' => $nasty, 'ZNICKNAME' => $nasty, 'ZORGANIZATION' => $nasty, 'ZDEPARTMENT' => $nasty, 'ZJOBTITLE' => $nasty, 'ZMAIDENNAME' => $nasty, 'ZPHONETICFIRSTNAME' => $nasty, 'ZPHONETICMIDDLENAME' => $nasty, 'ZPHONETICLASTNAME' => $nasty, 'ZPHONETICORGANIZATION' => $nasty, 'ZUNIQUEID' => 'ok-uid:ABPerson'],
            [
                'ZABCDEMAILADDRESS' => [['ZADDRESS' => "jan@example.com\nBCC:evil@example.com", 'ZLABEL' => $nasty]],
                'ZABCDPHONENUMBER' => [['ZFULLNUMBER' => "+31\n6", 'ZLABEL' => $nasty]],
                'ZABCDURLADDRESS' => [['ZURL' => "https://e.example/\r\nX-INJECT:1", 'ZLABEL' => $nasty]],
                'ZABCDPOSTALADDRESS' => [['ZSTREET' => $nasty, 'ZCITY' => $nasty, 'ZSTATE' => $nasty, 'ZZIPCODE' => $nasty, 'ZCOUNTRYNAME' => $nasty, 'ZCOUNTRYCODE' => $nasty, 'ZSUBLOCALITY' => $nasty, 'ZLABEL' => $nasty]],
                'ZABCDRELATEDNAME' => [['ZNAME' => $nasty, 'ZLABEL' => $nasty]],
                'ZABCDSOCIALPROFILE' => [['ZURLSTRING' => $nasty, 'ZSERVICENAME' => $nasty]],
                'ZABCDMESSAGINGADDRESS' => [['ZADDRESS' => $nasty, 'ZSERVICE' => 4, 'ZLABEL' => $nasty]],
                'ZABCDCONTACTDATE' => [['ZDATE' => 100000.0, 'ZLABEL' => $nasty]],
                'ZABCDNOTE' => [['ZTEXT' => $nasty]],
            ],
        );
        $text = $this->convert($f)['text'];

        $this->assertAllCardsParseClean($text, 1);
        $this->assertSame(1, preg_match_all('/^BEGIN:VCARD/m', $text), 'No value may start another card.');
        $this->assertStringNotContainsString("\nBCC:", $text);
        $this->assertStringNotContainsString("\nX-INJECT:", $text);
        $vcard = Reader::read($text);
        $this->assertSame("jan@example.com\nBCC:evil@example.com", $vcard->EMAIL->getValue());
        $this->assertSame(1, preg_match('//u', $text), 'The output is valid UTF-8.');
        $this->assertSame(0, preg_match('/[\x00-\x08\x0B\x0C\x0E-\x1F]/', $text), 'No control characters.');
    }

    public function test_year_less_birthdays_anniversaries_messaging_and_dates(): void
    {
        $f = $this->fixture();
        $noYear = (new \DateTimeImmutable('1604-04-12 12:00:00 UTC'))->getTimestamp() - 978_307_200;
        $withYear = (new \DateTimeImmutable('1990-07-09 12:00:00 UTC'))->getTimestamp() - 978_307_200;
        $f->contact(['ZFIRSTNAME' => 'A', 'ZBIRTHDAY' => $noYear], ['ZABCDCONTACTDATE' => [['ZDATE' => $withYear, 'ZLABEL' => '_$!<Anniversary>!$_']]]);
        $f->contact(['ZFIRSTNAME' => 'B', 'ZBIRTHDAY' => $withYear]);
        $f->contact(['ZFIRSTNAME' => 'C', 'ZBIRTHDAYYEARLESS' => (new \DateTimeImmutable('2001-12-24 12:00:00 UTC'))->getTimestamp() - 978_307_200]);
        $f->contact(['ZFIRSTNAME' => 'D'], ['ZABCDMESSAGINGADDRESS' => [['ZADDRESS' => 'dee', 'ZSERVICE' => 4]]]);
        $text = $this->convert($f)['text'];

        $this->assertAllCardsParseClean($text, 4);
        $this->assertStringContainsString("BDAY:--0412\r\n", $text);
        $this->assertStringContainsString("BDAY:1990-07-09\r\n", $text);
        $this->assertStringContainsString("BDAY:--1224\r\n", $text);
        $this->assertMatchesRegularExpression('/item1\.X-ABDATE:1990-07-09/', $text);
        $this->assertStringContainsString('X-ABLabel:Anniversary', $text);
        $this->assertStringContainsString('IMPP;X-SERVICE-TYPE=Skype:skype:dee', $text);
    }

    public function test_photos_inline_external_and_thumbnail_fallback_are_all_embedded(): void
    {
        $inline = AbbuFixture::jpeg(40, 40);
        $external = AbbuFixture::jpeg(60, 60);
        $thumb = AbbuFixture::jpeg(20, 20);
        $f = $this->fixture();
        $f->contact(['ZFIRSTNAME' => 'Inline', 'ZIMAGEDATA' => AbbuFixture::inlinePhoto($inline)]);
        $f->contact(['ZFIRSTNAME' => 'External', 'ZIMAGEDATA' => AbbuFixture::externalPhoto('AAAA-BBBB')]);
        $f->contact(['ZFIRSTNAME' => 'Thumb', 'ZTHUMBNAILIMAGEDATA' => AbbuFixture::inlinePhoto($thumb)]);
        $f->contact(['ZFIRSTNAME' => 'Gone', 'ZIMAGEDATA' => AbbuFixture::externalPhoto('NOT-THERE')]);
        $out = $this->convert($f, external: ['AAAA-BBBB' => $external]);

        $this->assertAllCardsParseClean($out['text'], 4);
        foreach ([$inline, $external, $thumb] as $bytes) {
            $this->assertStringContainsString(base64_encode($bytes), str_replace(["\r\n "], '', $out['text']));
        }
        $this->assertSame(3, $out['report']['photosEmbedded']);
        $this->assertSame(1, $out['report']['photosFromThumbnail']);
        $this->assertSame(1, $out['report']['photosMissing'], 'A missing external photo is reported, the card is still converted.');
        $this->assertSame(0, $out['report']['photosReduced']);
        $this->assertSame(4, $out['report']['contactsConverted']);
    }

    public function test_an_oversized_card_reduces_only_the_photo_and_never_drops_it(): void
    {
        $big = AbbuFixture::jpeg(1500, 1500, 98, 30);
        $this->assertGreaterThan(200_000, strlen($big));
        $make = function () use ($big): AbbuFixture {
            $f = $this->fixture();
            $f->contact(['ZFIRSTNAME' => 'Big', 'ZLASTNAME' => 'Photo', 'ZORGANIZATION' => 'Acme', 'ZIMAGEDATA' => AbbuFixture::inlinePhoto($big)], ['ZABCDEMAILADDRESS' => [['ZADDRESS' => 'big@example.com']]]);

            return $f;
        };
        $uncapped = $this->convert($make());
        $capped = $this->convert($make(), new ContactsArchiveMapper(cardCap: 200_000, groupCap: 400_000));

        $this->assertSame(1, $capped['report']['photosReduced']);
        $this->assertSame(1, $capped['report']['photosEmbedded']);
        $this->assertSame([], $capped['report']['cardsFailed']);
        $this->assertLessThanOrEqual(200_000, strlen($capped['text']));
        $this->assertAllCardsParseClean($capped['text'], 1);
        $photo = Reader::read($capped['text'])->PHOTO->getValue();
        $info = getimagesizefromstring((string) $photo);
        $this->assertNotFalse($info, 'The reduced photo is a decodable image.');
        $this->assertSame('image/jpeg', $info['mime']);
        $this->assertLessThanOrEqual(1500, max($info[0], $info[1]));
        $strip = static fn (string $t): string => implode("\r\n", array_filter(explode("\r\n", str_replace("\r\n ", '', $t)), static fn (string $l): bool => ! str_starts_with($l, 'PHOTO')));
        $this->assertSame($strip($uncapped['text']), $strip($capped['text']), 'Everything except the photo is identical.');
    }

    public function test_a_photo_that_cannot_fit_fails_the_card_with_a_typed_reason_instead_of_being_dropped(): void
    {
        $f = $this->fixture();
        $f->contact(['ZFIRSTNAME' => 'Huge', 'ZIMAGEDATA' => AbbuFixture::inlinePhoto(AbbuFixture::jpeg(1200, 1200, 98))]);
        $f->contact(['ZFIRSTNAME' => 'Plain']);
        $out = $this->convert($f, new ContactsArchiveMapper(cardCap: 1_500, groupCap: 3_000));

        $this->assertSame(['photo_too_large' => 1], $out['report']['cardsFailed']);
        $this->assertSame(1, $out['report']['contactsConverted']);
        $this->assertSame(2, $out['report']['contactsInFile']);
        $this->assertStringNotContainsString('FN:Huge', $out['text']);
    }

    public function test_groups_become_group_cards_after_the_contacts_and_only_the_catch_all_is_skipped(): void
    {
        $f = $this->fixture();
        $a = $f->contact(['ZFIRSTNAME' => 'A', 'ZUNIQUEID' => 'aaaaaaaa-0000-4000-8000-000000000001:ABPerson']);
        $b = $f->contact(['ZFIRSTNAME' => 'B', 'ZUNIQUEID' => 'aaaaaaaa-0000-4000-8000-000000000002:ABPerson']);
        $c = $f->contact(['ZFIRSTNAME' => 'C']);
        $f->group('card', [$a, $b, $c], 'cccccccc-0000-4000-8000-000000000000:ABGroup');
        $f->group('Friends', [$a, $b], 'ffffffff-0000-4000-8000-000000000000:ABGroup');
        $f->group('Nobody', []);
        $out = $this->convert($f);

        $this->assertAllCardsParseClean($out['text'], 4);
        $kinds = array_map(static fn ($i): string => $i->kind, $out['items']);
        $this->assertSame(['contact', 'contact', 'contact', 'group'], $kinds, 'Contacts come before groups.');
        $this->assertStringContainsString("X-ADDRESSBOOKSERVER-KIND:group\r\n", $out['text']);
        $this->assertStringContainsString('X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:aaaaaaaa-0000-4000-8000-000000000001', $out['text']);
        $this->assertStringContainsString('X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:aaaaaaaa-0000-4000-8000-000000000002', $out['text']);
        $this->assertStringContainsString('UID:ffffffff-0000-4000-8000-000000000000', $out['text']);
        $r = $out['report'];
        $this->assertSame([3, 3, 1, 1, 1], [$r['groupsInFile'] + 0 === 3 ? 3 : 0, $r['contactsInFile'], $r['groupsConverted'], $r['groupsSkippedCatchAll'], $r['groupsEmpty']]);
    }

    public function test_a_big_group_is_a_real_group_and_is_never_skipped_for_its_size(): void
    {
        $f = $this->fixture();
        $pks = [];
        for ($i = 0; $i < 3001; $i++) {
            $pks[] = $f->contact(['ZFIRSTNAME' => 'N'.$i]);
        }
        $f->group('Everyone but one', array_slice($pks, 0, 3000));
        $out = $this->convert($f, limit: 500);

        $this->assertSame(1, $out['report']['groupsConverted']);
        $this->assertSame(0, $out['report']['groupsSkippedCatchAll']);
        $this->assertSame(3000, $out['report']['groupMembers']);
        $group = end($out['items']);
        $this->assertSame(3000, substr_count($group->text, 'X-ADDRESSBOOKSERVER-MEMBER:'));
    }

    public function test_a_group_over_the_group_cap_is_split_so_no_member_is_lost(): void
    {
        $f = $this->fixture();
        $pks = [];
        for ($i = 0; $i < 400; $i++) {
            $pks[] = $f->contact(['ZFIRSTNAME' => 'N'.$i]);
        }
        $f->group('Large', array_slice($pks, 0, 300));
        $out = $this->convert($f, new ContactsArchiveMapper(cardCap: 2_097_152, groupCap: 8_000));
        $groups = array_values(array_filter($out['items'], static fn ($i): bool => $i->kind === 'group'));

        $this->assertGreaterThan(1, count($groups));
        $this->assertSame(300, array_sum(array_map(static fn ($g): int => substr_count($g->text, 'X-ADDRESSBOOKSERVER-MEMBER:'), $groups)));
        foreach ($groups as $g) {
            $this->assertLessThanOrEqual(8_000, strlen($g->text));
        }
        $this->assertSame(count($groups) - 1, $out['report']['groupCardsSplit']);
        $this->assertCount(count($groups), array_unique(array_map(static fn ($g): string => $g->uid, $groups)));
    }

    public function test_entity_numbers_are_resolved_by_name_not_hard_coded(): void
    {
        $f = $this->fixture(shift: 1);
        $a = $f->contact(['ZFIRSTNAME' => 'Shifted']);
        $b = $f->contact(['ZFIRSTNAME' => 'Other']);
        $f->contact(['ZFIRSTNAME' => 'Third']);
        $f->group('Pair', [$a, $b]);
        $out = $this->convert($f);

        $this->assertSame(3, $out['report']['contactsConverted']);
        $this->assertSame(1, $out['report']['groupsConverted']);
    }

    public function test_nameless_contacts_fall_back_and_fully_empty_ones_are_counted_not_lost(): void
    {
        $f = $this->fixture();
        $f->contact(['ZORGANIZATION' => 'Only Org']);
        $f->contact([], ['ZABCDEMAILADDRESS' => [['ZADDRESS' => 'only@example.com']]]);
        $f->contact([]);
        $out = $this->convert($f);

        $this->assertStringContainsString('FN:Only Org', $out['text']);
        $this->assertStringContainsString('FN:only@example.com', $out['text']);
        $this->assertSame(2, $out['report']['contactsConverted']);
        $this->assertSame(1, $out['report']['contactsSkippedEmpty']);
    }

    public function test_unconverted_data_is_reported_by_kind(): void
    {
        $f = $this->fixture();
        $f->contact(['ZFIRSTNAME' => 'X', 'ZMEMOJIMETADATA' => 'blob'], ['ZABCDUNKNOWNPROPERTY' => [['ZDATA' => 'x'], ['ZDATA' => 'y']]]);
        $out = $this->convert($f);

        $this->assertSame(['memoji' => 1, 'unknown_property' => 2], $out['report']['unconvertedFields']);
    }

    public function test_steps_of_any_size_give_the_same_cards_and_the_report_adds_up(): void
    {
        $f = $this->fixture();
        $pks = [];
        for ($i = 0; $i < 25; $i++) {
            $pks[] = $f->contact(['ZFIRSTNAME' => 'N'.$i], $i % 5 === 0 ? [] : ['ZABCDEMAILADDRESS' => [['ZADDRESS' => "n$i@example.com"]]]);
        }
        $f->group('Some', array_slice($pks, 0, 10));
        $whole = $this->convert($f, limit: 1000);
        $stepped = $this->convert($f, limit: 1);

        $this->assertSame($whole['text'], $stepped['text']);
        $r = $stepped['report'];
        $this->assertSame($r['contactsInFile'], $r['contactsConverted'] + $r['contactsSkippedEmpty'] + array_sum($r['cardsFailed']));
        $this->assertSame($r['groupsInFile'], $r['groupsConverted'] + $r['groupsSkippedCatchAll'] + $r['groupsEmpty']);
    }
}
