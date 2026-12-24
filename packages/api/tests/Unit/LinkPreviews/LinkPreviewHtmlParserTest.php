<?php

declare(strict_types=1);

namespace Tests\Unit\LinkPreviews;

use App\Services\LinkPreviews\LinkPreviewHtmlParser;
use PHPUnit\Framework\TestCase;

final class LinkPreviewHtmlParserTest extends TestCase
{
    private const URL = 'https://news.example/articles/one';

    public function test_prefers_open_graph_then_falls_back(): void
    {
        $html = '<html><head><title>Plain title</title>'
            .'<meta property="og:title" content="OG title">'
            .'<meta name="twitter:title" content="Twitter title">'
            .'<meta name="description" content="Meta description">'
            .'<meta property="og:site_name" content="News">'
            .'<meta property="og:image" content="/img/cover.png">'
            .'</head><body></body></html>';

        $parsed = (new LinkPreviewHtmlParser)->parse($html, 'text/html', self::URL);

        $this->assertNotNull($parsed);
        $this->assertSame('OG title', $parsed['title']);
        $this->assertSame('Meta description', $parsed['description']);
        $this->assertSame('News', $parsed['siteName']);
        $this->assertSame('https://news.example/img/cover.png', $parsed['imageUrl']);
    }

    public function test_title_falls_back_to_twitter_then_title_element(): void
    {
        $parser = new LinkPreviewHtmlParser;

        $twitter = $parser->parse('<head><meta name="twitter:title" content="T"><title>X</title></head>', 'text/html', self::URL);
        $plain = $parser->parse('<head><title> Just &amp; the   title </title></head>', 'text/html', self::URL);

        $this->assertSame('T', $twitter['title'] ?? null);
        $this->assertSame('Just & the title', $plain['title'] ?? null);
        $this->assertNull($plain['description'] ?? null);
        $this->assertNull($plain['siteName'] ?? null);
        $this->assertNull($plain['imageUrl'] ?? null);
    }

    public function test_page_without_a_title_has_no_preview(): void
    {
        $this->assertNull((new LinkPreviewHtmlParser)->parse('<head><meta name="description" content="x"></head>', 'text/html', self::URL));
        $this->assertNull((new LinkPreviewHtmlParser)->parse('<head><title>   </title></head>', 'text/html', self::URL));
    }

    public function test_utf8_page_that_declares_its_charset_only_in_the_header(): void
    {
        $html = '<html><head><title>Caf'."\u{00E9}".' na'."\u{00EF}".'ve '."\u{2603}".'</title></head></html>';

        $parsed = (new LinkPreviewHtmlParser)->parse($html, 'text/html; charset=UTF-8', self::URL);

        $this->assertSame("Caf\u{00E9} na\u{00EF}ve \u{2603}", $parsed['title'] ?? null);
    }

    public function test_iso_8859_1_page_with_a_meta_charset(): void
    {
        $html = "<html><head><meta charset=\"ISO-8859-1\"><title>Caf\xE9 cr\xE8me</title></head></html>";

        $parsed = (new LinkPreviewHtmlParser)->parse($html, 'text/html', self::URL);

        $this->assertSame("Caf\u{00E9} cr\u{00E8}me", $parsed['title'] ?? null);
    }

    public function test_http_equiv_charset_and_unknown_charset_fall_back_to_utf8(): void
    {
        $latin = "<head><meta http-equiv=\"Content-Type\" content=\"text/html; charset=windows-1252\"><title>Na\xEFve</title></head>";
        $unknown = "<head><title>Caf\u{00E9}</title></head>";

        $this->assertSame("Na\u{00EF}ve", (new LinkPreviewHtmlParser)->parse($latin, 'text/html', self::URL)['title'] ?? null);
        $this->assertSame("Caf\u{00E9}", (new LinkPreviewHtmlParser)->parse($unknown, 'text/html; charset=x-made-up', self::URL)['title'] ?? null);
    }

    public function test_strips_control_and_bidi_override_characters_and_collapses_whitespace(): void
    {
        $title = "Pay\u{202E}lapyap\u{202C}\x07 now\u{2066}!\u{2069}\n\n\tok";

        $parsed = (new LinkPreviewHtmlParser)->parse('<head><title>'.$title.'</title></head>', 'text/html; charset=utf-8', self::URL);

        $this->assertSame('Paylapyap now! ok', $parsed['title'] ?? null);
    }

    public function test_cuts_long_text_on_a_grapheme_boundary(): void
    {
        $family = "\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}";
        $text = str_repeat('a', LinkPreviewHtmlParser::TITLE_MAX - 1).$family.'tail';

        $cut = LinkPreviewHtmlParser::cleanText($text, LinkPreviewHtmlParser::TITLE_MAX);

        $this->assertSame(str_repeat('a', LinkPreviewHtmlParser::TITLE_MAX - 1).$family, $cut);
        $this->assertSame(80, grapheme_strlen(LinkPreviewHtmlParser::cleanText(str_repeat('é', 100), LinkPreviewHtmlParser::SITE_NAME_MAX)));
    }

    public function test_reads_only_the_head(): void
    {
        $html = '<head><title>Head title</title></head><body><meta property="og:title" content="Body title"></body>';

        $this->assertSame('Head title', (new LinkPreviewHtmlParser)->parse($html, 'text/html', self::URL)['title'] ?? null);
    }

    public function test_icon_candidates_in_page_order_then_favicon_and_never_svg(): void
    {
        $html = '<head><title>T</title>'
            .'<link rel="icon" type="image/svg+xml" href="/icon.svg">'
            .'<link rel="mask-icon" href="/mask.png">'
            .'<link rel="shortcut icon" href="/static/fav.ico">'
            .'<link rel="apple-touch-icon" href="https://cdn.example/touch.png">'
            .'</head>';

        $parsed = (new LinkPreviewHtmlParser)->parse($html, 'text/html', self::URL);

        $this->assertSame([
            'https://news.example/static/fav.ico',
            'https://cdn.example/touch.png',
            'https://news.example/favicon.ico',
        ], $parsed['iconUrls'] ?? null);
    }

    public function test_image_url_is_resolved_against_the_final_url_and_must_be_http(): void
    {
        $relative = (new LinkPreviewHtmlParser)->parse('<head><title>T</title><meta property="og:image" content="cover.jpg"></head>', 'text/html', self::URL);
        $scheme = (new LinkPreviewHtmlParser)->parse('<head><title>T</title><meta property="og:image" content="javascript:alert(1)"><meta name="twitter:image" content="//cdn.example/t.png"></head>', 'text/html', self::URL);

        $this->assertSame('https://news.example/articles/cover.jpg', $relative['imageUrl'] ?? null);
        $this->assertSame('https://cdn.example/t.png', $scheme['imageUrl'] ?? null);
    }
}
