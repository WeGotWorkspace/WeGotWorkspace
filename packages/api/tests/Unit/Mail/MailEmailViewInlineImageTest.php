<?php

declare(strict_types=1);

namespace Tests\Unit\Mail;

use App\Services\Mail\Jmap\MailEmailView;
use PHPUnit\Framework\TestCase;

/**
 * An HTML message with an image it shows by `cid:` (#401): the image is a body part the client
 * needs by Content-ID, not a file to list. The client points `cid:` at the part's blob.
 */
final class MailEmailViewInlineImageTest extends TestCase
{
    public function test_a_related_image_is_an_attachment_with_its_content_id_and_inline_disposition(): void
    {
        $body = MailEmailView::body('e1', self::related(), ['fetchHTMLBodyValues' => true], [
            'htmlBody' => true,
            'attachments' => true,
            'bodyValues' => true,
        ]);

        $this->assertSame('text/html', $body['htmlBody'][0]['type']);
        $html = $body['bodyValues']->{$body['htmlBody'][0]['partId']}['value'];
        $this->assertStringContainsString('src="cid:logo.1@example.test"', $html);

        $this->assertCount(1, $body['attachments']);
        $image = $body['attachments'][0];
        $this->assertSame('image/png', $image['type']);
        $this->assertSame('inline', $image['disposition']);
        $this->assertSame('logo.1@example.test', $image['cid']);
        $this->assertSame('mb-e1-'.$image['partId'], $image['blobId']);
    }

    /** A `multipart/alternative` text + `multipart/related` HTML with one PNG, as mail clients send it. */
    public static function related(): string
    {
        $png = chunk_split(base64_encode((string) base64_decode(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
        )), 76, "\r\n");

        return implode("\r\n", [
            'From: alice@example.test',
            'To: bob@example.test',
            'Subject: [wgw-e2e] inline image',
            'Message-ID: <wgw-inline-image@example.test>',
            'Date: Thu, 24 Dec 2026 10:00:00 +0000',
            'MIME-Version: 1.0',
            'Content-Type: multipart/alternative; boundary="alt"',
            '',
            '--alt',
            'Content-Type: text/plain; charset=utf-8',
            '',
            'Our logo.',
            '--alt',
            'Content-Type: multipart/related; boundary="rel"; type="text/html"',
            '',
            '--rel',
            'Content-Type: text/html; charset=utf-8',
            '',
            '<p>Our logo:</p><img id="wgw-inline" src="cid:logo.1@example.test" alt="logo">',
            '--rel',
            'Content-Type: image/png',
            'Content-Transfer-Encoding: base64',
            'Content-ID: <logo.1@example.test>',
            'Content-Disposition: inline',
            '',
            rtrim($png),
            '--rel--',
            '--alt--',
            '',
        ]);
    }
}
