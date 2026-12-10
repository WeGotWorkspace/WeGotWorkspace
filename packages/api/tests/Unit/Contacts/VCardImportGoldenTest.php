<?php

declare(strict_types=1);

namespace Tests\Unit\Contacts;

use App\Services\Contacts\Conversion\ContactCardVcfImportSupport;
use App\Services\Contacts\Conversion\ConversionSupport;
use App\Services\Contacts\Conversion\VCardJsContactConverter;
use App\Services\VObject\VObjectPayloadGuard;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/**
 * The server half of the golden compare for the client-side vCard reader (Epic #2388, local-first
 * import). `tests/fixtures/contacts-import/<name>.vcf` is converted by `VCardJsContactConverter`
 * and must equal the committed `<name>.golden.ndjson`; the client reader (packages/apps,
 * `lib/local-import/vcard/vcard-golden.test.ts`) must produce the SAME file from the SAME vCards.
 * So a change to either converter fails one of the two suites until both agree again.
 *
 * Regenerate after an intended server change (then review the diff, the client suite will tell you
 * what to port):  WGW_UPDATE_GOLDEN=1 vendor/bin/phpunit --filter VCardImportGoldenTest
 */
final class VCardImportGoldenTest extends TestCase
{
    public const FIXTURES = ['edge-cases', 'apple-cases', 'generated-corpus'];

    private static function dir(): string
    {
        return __DIR__.'/../../fixtures/contacts-import';
    }

    /** @return iterable<string, array{string}> */
    public static function fixtures(): iterable
    {
        foreach (self::FIXTURES as $name) {
            yield $name => [$name];
        }
    }

    /** One JSON line per card: the card, or {"__error": message} when the server cannot read it. */
    public static function convertFile(string $name): string
    {
        $vcf = file_get_contents(self::dir().'/'.$name.'.vcf');
        self::assertIsString($vcf);
        $converter = new VCardJsContactConverter;
        $out = '';
        foreach (ContactCardVcfImportSupport::splitVcards($vcf) as $block) {
            try {
                $row = $converter->cardFromVCard($block);
            } catch (\Throwable $e) {
                $row = ['__error' => $e->getMessage()];
            }
            $out .= json_encode($row, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION | JSON_THROW_ON_ERROR)."\n";
        }

        return $out;
    }

    #[DataProvider('fixtures')]
    public function test_server_output_equals_the_committed_golden_file(string $name): void
    {
        $actual = self::convertFile($name);
        $path = self::dir().'/'.$name.'.golden.ndjson';
        if (getenv('WGW_UPDATE_GOLDEN') === '1') {
            file_put_contents($path, $actual);
        }
        $expected = file_get_contents($path);
        self::assertIsString($expected, "missing golden file {$path}");
        self::assertSame($expected, $actual, "The server converter no longer matches {$name}.golden.ndjson. The client reader is checked against that file: port the change (see packages/apps/docs/local-import.md), then regenerate with WGW_UPDATE_GOLDEN=1.");
    }

    public function test_server_seeds_the_cards_it_rejects_like_the_client_does(): void
    {
        // The client reads the card the server rejects (a line of only NBSP); both must seed the same UID.
        $vcf = file_get_contents(self::dir().'/apple-cases.vcf');
        self::assertIsString($vcf);
        $blocks = ContactCardVcfImportSupport::splitVcards($vcf);
        self::assertSame(
            'urn:uuid:747935a1-d9fa-21ce-6ae7-8c573c798c0a',
            ConversionSupport::seedVCardUid($blocks[34]),
        );
    }

    public function test_limit_constants_match_the_client_reader(): void
    {
        $ts = file_get_contents(__DIR__.'/../../../../apps/src/lib/local-import/vcard/vcard-text.ts');
        self::assertIsString($ts);
        self::assertStringContainsString('MAX_VCARD_BYTES = '.number_format(VObjectPayloadGuard::MAX_VCARD_BYTES, 0, '', '_'), $ts);
        self::assertStringContainsString('MAX_VCARD_PROPERTIES = '.VObjectPayloadGuard::MAX_VCARD_PROPERTIES, $ts);
    }
}
