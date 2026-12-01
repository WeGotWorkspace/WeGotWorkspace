<?php

declare(strict_types=1);

namespace Tests\Unit\LinkPreviews;

use App\Services\LinkPreviews\LinkPreviewUrls;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

final class LinkPreviewUrlsTest extends TestCase
{
    private const FIXTURE = __DIR__.'/../../fixtures/chat-url-extraction.json';

    /**
     * @param  list<string>  $urls
     */
    #[DataProvider('extractionCases')]
    public function test_body_extraction_matches_the_shared_client_fixture(string $body, array $urls): void
    {
        $this->assertSame($urls, LinkPreviewUrls::extractFromBody($body));
    }

    #[DataProvider('matchCases')]
    public function test_body_match_is_a_normalized_exact_match(string $previewUrl, string $body, bool $match): void
    {
        $this->assertSame($match, LinkPreviewUrls::bodyContains($body, $previewUrl));
    }

    public function test_normalize_lowercases_scheme_and_host_and_drops_default_port_and_fragment(): void
    {
        $this->assertSame('https://example.com/A?b=C', LinkPreviewUrls::normalize('HTTPS://Example.COM:443/A?b=C#frag'));
        $this->assertSame('http://example.com:8080/', LinkPreviewUrls::normalize('http://example.com:8080/'));
        $this->assertSame('https://example.com/x', LinkPreviewUrls::normalize('https://example.com./x'));
        $this->assertSame('https://xn--bcher-kva.example/x', LinkPreviewUrls::normalize('https://Bücher.example/x'));
        $this->assertNull(LinkPreviewUrls::normalize('ftp://example.com/x'));
        $this->assertNull(LinkPreviewUrls::normalize('not a url'));
        $this->assertNull(LinkPreviewUrls::normalize('/relative/path'));
    }

    /**
     * @return iterable<string, array{0: string}>
     */
    public static function tokenLikeUrls(): iterable
    {
        foreach (['access_token', 'id_token', 'api_key', 'apikey', 'X-Amz-Signature', 'state', 'code', 'otp', 'reset', 'invite', 'magic', 'session_id', 'Password', 'client_secret', 'auth'] as $key) {
            yield $key => ['https://example.com/cb?'.$key.'=abc'];
        }
        yield 'second key' => ['https://example.com/cb?page=2&token=abc'];
        yield 'encoded key' => ['https://example.com/cb?access%5Ftoken=abc'];
    }

    #[DataProvider('tokenLikeUrls')]
    public function test_token_like_query_keys_are_detected(string $url): void
    {
        $this->assertTrue(LinkPreviewUrls::hasTokenLikeQueryKey($url));
    }

    /**
     * @return iterable<string, array{0: string}>
     */
    public static function harmlessUrls(): iterable
    {
        foreach (['page', 'author', 'authors', 'design', 'designer', 'keyword', 'keywords', 'signup', 'statement', 'codec', 'q'] as $key) {
            yield $key => ['https://example.com/a?'.$key.'=1'];
        }
        yield 'no query' => ['https://example.com/a'];
        yield 'token only in the path' => ['https://example.com/token/abc'];
    }

    #[DataProvider('harmlessUrls')]
    public function test_harmless_query_keys_are_still_fetched(string $url): void
    {
        $this->assertFalse(LinkPreviewUrls::hasTokenLikeQueryKey($url));
    }

    /**
     * @return iterable<string, array{0: string, 1: list<string>}>
     */
    public static function extractionCases(): iterable
    {
        foreach (self::fixture()['extraction'] as $case) {
            yield $case['name'] => [$case['body'], $case['urls']];
        }
    }

    /**
     * @return iterable<string, array{0: string, 1: string, 2: bool}>
     */
    public static function matchCases(): iterable
    {
        foreach (self::fixture()['matches'] as $case) {
            yield $case['name'] => [$case['previewUrl'], $case['body'], $case['match']];
        }
    }

    /**
     * @return array{extraction: list<array{name: string, body: string, urls: list<string>}>, matches: list<array{name: string, previewUrl: string, body: string, match: bool}>}
     */
    private static function fixture(): array
    {
        $decoded = json_decode((string) file_get_contents(self::FIXTURE), true, flags: JSON_THROW_ON_ERROR);
        self::assertIsArray($decoded);

        /** @var array{extraction: list<array{name: string, body: string, urls: list<string>}>, matches: list<array{name: string, previewUrl: string, body: string, match: bool}>} $decoded */
        return $decoded;
    }
}
