<?php

declare(strict_types=1);

namespace Tests\Unit\Federation;

use App\Services\Federation\Host\WorkspaceAddress;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\TestCase;

final class WorkspaceAddressTest extends TestCase
{
    /** @return array<string, array{string, string}> */
    public static function accepted(): array
    {
        return [
            'bare host means https' => ['work.example', 'https://work.example'],
            'trailing slash' => ['https://work.example/', 'https://work.example'],
            'upper case and spaces' => ['  HTTPS://Work.Example  ', 'https://work.example'],
            'port kept' => ['https://work.example:8443', 'https://work.example:8443'],
            'default port dropped' => ['https://work.example:443', 'https://work.example'],
            'subdomain' => ['https://a.b.work.example', 'https://a.b.work.example'],
            'trailing dot' => ['https://work.example.', 'https://work.example'],
            'idn as punycode' => ['https://bücher.example', 'https://xn--bcher-kva.example'],
        ];
    }

    #[DataProvider('accepted')]
    public function test_normalizes_to_one_origin_spelling(string $typed, string $origin): void
    {
        $this->assertSame($origin, WorkspaceAddress::normalize($typed));
    }

    /** @return array<string, array{string}> */
    public static function refused(): array
    {
        return [
            'empty' => [''],
            'path prefix is out of v1' => ['https://work.example/workspace'],
            'query' => ['https://work.example?a=1'],
            'dangling query' => ['https://work.example?'],
            'fragment' => ['https://work.example#x'],
            'user info' => ['https://user:pass@work.example'],
            'ftp' => ['ftp://work.example'],
            'javascript' => ['javascript:alert(1)'],
            'plain http to a public name' => ['http://work.example'],
            'ipv4 literal' => ['https://93.184.216.34'],
            'private ipv4 literal' => ['https://10.0.0.5'],
            'ipv6 literal' => ['https://[2001:db8::1]'],
            'mapped ipv6 literal' => ['https://[::ffff:10.0.0.1]'],
            'single label' => ['https://intranet'],
            'port zero' => ['https://work.example:0'],
            'port too big' => ['https://work.example:70000'],
            'whitespace inside' => ['https://work .example'],
            'backslash trick' => ['https://work.example\\@evil.example'],
            'control byte' => ["https://work.example\x00"],
            'too long' => ['https://'.str_repeat('a', 300).'.example'],
            'underscore host' => ['https://bad_host.example'],
            'leading hyphen label' => ['https://-bad.example'],
        ];
    }

    #[DataProvider('refused')]
    public function test_refuses_everything_that_is_not_a_public_https_origin(string $typed): void
    {
        $this->assertNull(WorkspaceAddress::normalize($typed));
    }

    public function test_an_origin_that_does_not_fit_the_columns_is_refused(): void
    {
        // 251 characters: a valid host, but "https://" pushes the origin past 255.
        $host = str_repeat(str_repeat('a', 60).'.', 4).'com';
        $this->assertSame(247, strlen($host));
        $host = 'a'.$host.'bbb';
        $this->assertGreaterThan(247, strlen($host));
        $this->assertLessThanOrEqual(253, strlen($host));
        $this->assertNull(WorkspaceAddress::normalize($host));
        $this->assertSame('https://'.substr($host, 0, 10).'.example', WorkspaceAddress::normalize(substr($host, 0, 10).'.example'));
    }

    public function test_loopback_is_only_allowed_in_local_and_testing(): void
    {
        $this->assertSame('http://localhost:8001', WorkspaceAddress::normalize('http://localhost:8001'));
        $this->assertSame('http://127.0.0.1:9090', WorkspaceAddress::normalize('http://127.0.0.1:9090'));

        $this->app['env'] = 'production';
        $this->assertNull(WorkspaceAddress::normalize('http://localhost:8001'));
        $this->assertNull(WorkspaceAddress::normalize('https://localhost'));
        $this->assertNull(WorkspaceAddress::normalize('http://127.0.0.1:9090'));
        $this->assertSame('https://work.example', WorkspaceAddress::normalize('work.example'));
    }

    public function test_display_host_drops_the_scheme(): void
    {
        $this->assertSame('work.example:8443', WorkspaceAddress::displayHost('https://work.example:8443'));
    }
}
