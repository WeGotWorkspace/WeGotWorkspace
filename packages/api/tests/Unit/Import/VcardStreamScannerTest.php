<?php

declare(strict_types=1);

namespace Tests\Unit\Import;

use App\Services\Contacts\Conversion\ContactCardVcfImportSupport;
use App\Services\Import\Adapters\VcardStreamScanner;
use PHPUnit\Framework\TestCase;

final class VcardStreamScannerTest extends TestCase
{
    /**
     * @return list<string> the text of each range, read back from the bytes
     */
    private function blocks(string $bytes): array
    {
        $stream = fopen('php://memory', 'r+');
        fwrite($stream, $bytes);
        rewind($stream);
        $blocks = [];
        foreach ((new VcardStreamScanner)->scan($stream) as $range) {
            $blocks[] = substr($bytes, $range->offset, $range->length);
        }
        fclose($stream);

        return $blocks;
    }

    public function test_ranges_match_the_blocks_of_the_in_memory_splitter(): void
    {
        $file = "\xEF\xBB\xBFprelude\r\nBEGIN:VCARD\r\nVERSION:3.0\r\nFN:A\r\nEND:VCARD\r\n"
            ."BEGIN:VCARD\r\nVERSION:3.0\r\nPRODID:x\r\nEND:VCARD\r\n"
            ."END:VCARD\r\n"
            ."begin:vcard\nFN:B\nNOTE:".str_repeat('y', 20000)."\nend:vcard\n"
            ."BEGIN:VCARD\nFN:Last without newline\nEND:VCARD\n"
            ."BEGIN:VCARD\nFN:Truncated\n";

        $blocks = $this->blocks($file);

        $this->assertCount(3, $blocks);
        $normalise = static fn (string $text): string => str_replace("\r\n", "\n", trim($text));
        $this->assertSame(
            array_map($normalise, ContactCardVcfImportSupport::splitVcards($file)),
            array_map($normalise, $blocks),
        );
    }

    public function test_the_last_card_without_a_trailing_newline_is_found(): void
    {
        $this->assertSame(["BEGIN:VCARD\nFN:A\nEND:VCARD"], $this->blocks("BEGIN:VCARD\nFN:A\nEND:VCARD"));
    }

    public function test_a_file_without_cards_yields_nothing(): void
    {
        $this->assertSame([], $this->blocks("hello\nworld\n"));
        $this->assertSame([], $this->blocks(''));
    }
}
