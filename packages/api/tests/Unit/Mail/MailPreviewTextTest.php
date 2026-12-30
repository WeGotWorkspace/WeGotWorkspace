<?php

declare(strict_types=1);

namespace Tests\Unit\Mail;

use App\Services\Mail\Index\MailMessageIndexer;
use App\Services\Mail\Mime\HtmlText;
use PHPUnit\Framework\TestCase;

/**
 * The list line of a message (#401) comes from the first bytes of its body: it must show the
 * sender's words, never their CSS or markup.
 */
final class MailPreviewTextTest extends TestCase
{
    public function test_a_style_block_cut_off_by_the_read_is_dropped(): void
    {
        $head = '<html><head><style>html, body { font-family: Helvetica } .x { color: red';

        self::assertSame('', MailMessageIndexer::preview('text/html', $head)[0]);
    }

    public function test_text_after_a_closed_head_survives_a_later_cut_style(): void
    {
        $head = '<html><body><span class="preheader">Codes voor vandaag.</span></body></html>'
            .'<html><head><style>table { mso-table-lspace: 0pt; }';

        self::assertSame('Codes voor vandaag.', MailMessageIndexer::preview('text/html', $head)[0]);
    }

    public function test_comments_are_dropped(): void
    {
        $head = '<!--[if gte mso 9]><xml><o:PixelsPerInch>96</o:PixelsPerInch></xml><![endif]--><p>Hallo</p>';

        self::assertSame('Hallo', MailMessageIndexer::preview('text/html', $head)[0]);
    }

    public function test_a_text_part_that_is_markup_is_read_as_html(): void
    {
        $head = "Bekijk de webversie\n<span>Beste lid, <br /><br />Het is feest &egrave;cht waar.</span>";

        self::assertSame(
            'Bekijk de webversie Beste lid, Het is feest ècht waar.',
            MailMessageIndexer::preview('text/plain; charset=utf-8', $head)[0],
        );
    }

    public function test_a_plain_text_with_angle_brackets_stays_as_it_is(): void
    {
        $text = 'From: Brian <brian@example.test> see <https://example.test>';

        self::assertFalse(HtmlText::looksLikeHtml($text));
        self::assertSame($text, MailMessageIndexer::preview('text/plain', $text)[0]);
    }

    public function test_bare_css_at_the_start_of_a_text_is_skipped(): void
    {
        self::assertSame('Beste Wouter', HtmlText::preview('96 html, body { font-family:Helvetica } table, td { } Beste Wouter'));
        self::assertSame('Hoi', HtmlText::preview('/* Foundation for Emails */ body { margin: 0 } Hoi'));
        self::assertSame('Drie gezichten.', HtmlText::preview('Drie gezichten. @media only screen { p { margin: 0 } }'));
    }

    public function test_braces_in_ordinary_words_stay(): void
    {
        self::assertSame('Hoi {naam}, welkom', HtmlText::preview('Hoi {naam}, welkom'));
    }

    public function test_comments_at_rules_arrows_and_colon_braces_in_ordinary_words_stay(): void
    {
        self::assertSame('Hello {name: Ada}, welcome', HtmlText::preview('Hello {name: Ada}, welcome'));
        self::assertSame('see /* note */ here', HtmlText::preview('see /* note */ here'));
        self::assertSame('Files under src/* are built', HtmlText::preview('Files under src/* are built'));
        self::assertSame('Use @media for responsive layout', HtmlText::preview('Use @media for responsive layout'));
        self::assertSame('Go from A --> B then stop', HtmlText::preview('Go from A --> B then stop'));
        self::assertSame('Go from A --> B then stop', HtmlText::toText('<p>Go from A --> B then stop</p>'));
    }

    public function test_a_single_part_quoted_printable_body_is_decoded(): void
    {
        $head = "<p>Je boodschappen komen eraan!=\r\n Bekijk =E2=80=8C je bestelling.</p>";

        self::assertSame(
            'Je boodschappen komen eraan! Bekijk je bestelling.',
            MailMessageIndexer::preview('text/html; charset=utf-8', $head, 'quoted-printable')[0],
        );
    }

    public function test_invisible_padding_and_stray_comment_ends_are_dropped(): void
    {
        $head = "<![endif]-->Maak iets moois \u{200C} \u{200C}&zwnj; \u{00AD}van je middag";

        self::assertSame('Maak iets moois van je middag', MailMessageIndexer::preview('text/html', $head)[0]);
        self::assertSame('Ga voor een tweede portie', MailMessageIndexer::preview('text/plain', '-->Ga voor een tweede portie')[0]);
    }
}
