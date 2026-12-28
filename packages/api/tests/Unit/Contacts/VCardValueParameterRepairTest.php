<?php

declare(strict_types=1);

namespace Tests\Unit\Contacts;

use App\Services\Contacts\VCardValueParameterRepair;
use PHPUnit\Framework\TestCase;
use Sabre\VObject\Component\VCard;
use Sabre\VObject\Reader;

final class VCardValueParameterRepairTest extends TestCase
{
    /** The exact card Google Contacts serves over CardDAV for a birthday without a year. */
    private const GOOGLE_CARD = "BEGIN:VCARD\r\nVERSION:3.0\r\nN:Ñúñez-Çelik;Zoë;;;\r\nFN:Zoë Ñúñez-Çelik\r\n"
        ."UID:4838843f0d8b20c0\r\nBDAY;VALUE=DATE,X-APPLE-OMIT-YEAR=1604:1604-12-24\r\n"
        ."item1.EMAIL;TYPE=PREF:zoe@example.org\r\nitem1.X-ABLabel:\r\nEND:VCARD\r\n";

    public function test_google_yearless_birthday_gets_its_own_parameter_and_parses(): void
    {
        $repaired = VCardValueParameterRepair::repair(self::GOOGLE_CARD);

        $this->assertStringContainsString("BDAY;VALUE=DATE;X-APPLE-OMIT-YEAR=1604:1604-12-24\r\n", $repaired);
        $card = Reader::read($repaired);
        $this->assertInstanceOf(VCard::class, $card);
        $this->assertSame('1604', (string) $card->BDAY['X-APPLE-OMIT-YEAR']);
        $this->assertSame('DATE', (string) $card->BDAY['VALUE']);
    }

    public function test_a_plain_second_value_is_dropped(): void
    {
        $this->assertSame(
            "BEGIN:VCARD\r\nBDAY;VALUE=DATE:2001-02-03\r\nEND:VCARD\r\n",
            VCardValueParameterRepair::repair("BEGIN:VCARD\r\nBDAY;VALUE=DATE,TEXT:2001-02-03\r\nEND:VCARD\r\n"),
        );
    }

    public function test_cards_without_a_value_list_are_returned_unchanged(): void
    {
        $card = "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:A\r\nBDAY;VALUE=DATE:1984-03-07\r\n"
            ."item8.URL;TYPE=PREF;VALUE=URI:https://acme.example/a,b\r\n"
            ."NOTE:see ;VALUE=DATE,X=1 in the text\r\n ;VALUE=DATE,X=1 on a folded line\r\nEND:VCARD\r\n";

        $this->assertSame($card, VCardValueParameterRepair::repair($card));
    }
}
