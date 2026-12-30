<?php

declare(strict_types=1);

namespace Tests\Unit\Mail;

use App\Services\Mail\Images\MailRemoteImageUrls;
use App\Services\Mail\Jmap\MailEmailView;
use PHPUnit\Framework\TestCase;

final class MailRemoteImageUrlsTest extends TestCase
{
    public function test_finds_every_place_an_image_loads_from_once_as_the_dom_reads_it(): void
    {
        $html = '<img src="https://a.test/1.png?x=1&amp;y=2"><img src=\'http://a.test/2.gif\'>'
            .'<td background=https://a.test/3.jpg><video poster="//a.test/4.png"></video>'
            .'<img srcset="https://a.test/5.png 1x, https://a.test/6.png 2x">'
            .'<div style="background:url(&quot;https://a.test/7.png&quot;)"></div>'
            .'<style>.x{background-image:url(\'https://a.test/8.png\')}</style>'
            .'<img src="https://a.test/1.png?x=1&y=2"><img src="cid:logo@x"><img src="data:image/png;base64,AA==">'
            .'<img src="javascript:alert(1)"><a href="https://a.test/link">x</a>';

        $this->assertSame([
            'https://a.test/1.png?x=1&y=2',
            'http://a.test/2.gif',
            'https://a.test/3.jpg',
            'https://a.test/4.png',
            'https://a.test/5.png',
            'https://a.test/6.png',
            'https://a.test/7.png',
            'https://a.test/8.png',
        ], MailRemoteImageUrls::extract($html));
    }

    public function test_caps_the_number_and_length(): void
    {
        $html = str_repeat('<img src="https://a.test/x">', 3).'<img src="https://a.test/'.str_repeat('y', 3000).'">';
        $this->assertSame(['https://a.test/x'], MailRemoteImageUrls::extract($html));
        $many = '';
        for ($i = 0; $i < 300; $i++) {
            $many .= '<img src="https://a.test/'.$i.'.png">';
        }
        $this->assertCount(MailRemoteImageUrls::MAX_URLS, MailRemoteImageUrls::extract($many));
    }

    public function test_email_get_lists_the_remote_images_of_the_html_part_only(): void
    {
        $raw = "From: a@x.test\r\nSubject: s\r\nMIME-Version: 1.0\r\nContent-Type: multipart/alternative; boundary=b\r\n\r\n"
            ."--b\r\nContent-Type: text/plain\r\n\r\nhttps://a.test/text.png\r\n"
            ."--b\r\nContent-Type: text/html\r\n\r\n<img src=\"https://a.test/1.png\"><img src=\"cid:x@y\">\r\n--b--\r\n";

        $body = MailEmailView::body('e1', $raw, [], ['remoteImages' => true]);

        $this->assertSame(['https://a.test/1.png'], $body['remoteImages']);
    }
}
