<?php

declare(strict_types=1);

namespace Tests\Support\Contract;

use App\Http\Support\ApiProblem;
use Illuminate\Http\Request;
use PHPUnit\Framework\Assert;
use Symfony\Component\HttpFoundation\Response;

/**
 * Every `/api/v1` response a feature test gets is checked against the OpenAPI
 * document (#3083). A response that does not match fails the test, unless its
 * "METHOD path status" is in `contract-baseline.json`: the debt we had when this
 * check started. That list only shrinks.
 *
 * With WGW_CONTRACT_RECORD=<dir> each PHPUnit process also appends one JSON line
 * per call to <dir>/calls-<pid>-<hex>.jsonl, which `scripts/contract-coverage.php`
 * reads to report and ratchet contract coverage.
 */
final class ContractRecorder
{
    public const string BASELINE = __DIR__.'/contract-baseline.json';

    private static ?string $file = null;

    /** @var array<string, mixed>|null */
    private static ?array $baseline = null;

    public static function check(Request $request, Response $response): void
    {
        $route = $request->route();
        if (! is_object($route) || ! method_exists($route, 'uri')) {
            return;
        }
        $uri = (string) $route->uri();
        if (! str_starts_with($uri, 'api/v1/')) {
            return;
        }
        $method = $request->getMethod();
        $path = substr($uri, strlen('api/v1'));
        $status = $response->getStatusCode();
        $type = (string) $response->headers->get('Content-Type', '');
        $content = $response->getContent();
        $mismatch = ResponseContract::shared()->mismatch(
            $method,
            $path,
            $status,
            $type,
            // A streamed or file response has no buffered body to check.
            is_string($content) ? $content : '',
        );

        self::record($method, $path, $status, $type, $mismatch);

        // Every REST error is problem details (#3142): a JSON error body on another type is a
        // hand-built response that skipped ApiProblem.
        $mediaType = strtolower(trim(explode(';', $type)[0]));
        if ($status >= 400 && str_ends_with($mediaType, 'json') && $mediaType !== ApiProblem::CONTENT_TYPE) {
            Assert::fail(sprintf(
                'The error response to %s %s %d is %s, not %s. Answer it with App\\Http\\Support\\ApiProblem.',
                $method, $path, $status, $mediaType, ApiProblem::CONTENT_TYPE,
            ));
        }

        $key = $method.' '.$path.' '.$status;
        if ($mismatch !== null && ! array_key_exists($key, self::baselineMismatches())) {
            Assert::fail(sprintf(
                "The response to %s does not match the OpenAPI contract: %s\n".
                'Fix the response or the contract (.agents/skills/api/testing.md, "Contract checks").',
                $key,
                $mismatch,
            ));
        }
    }

    /**
     * @return array<string, mixed> "METHOD path status" => the mismatch when it was baselined
     */
    public static function baselineMismatches(): array
    {
        if (self::$baseline === null) {
            $decoded = json_decode((string) file_get_contents(self::BASELINE), true);
            $mismatches = is_array($decoded) ? ($decoded['mismatches'] ?? []) : [];
            self::$baseline = is_array($mismatches) ? $mismatches : [];
        }

        return self::$baseline;
    }

    private static function record(string $method, string $path, int $status, string $type, ?string $mismatch): void
    {
        $dir = getenv('WGW_CONTRACT_RECORD');
        if (! is_string($dir) || $dir === '') {
            return;
        }
        if (self::$file === null) {
            if (! is_dir($dir)) {
                mkdir($dir, 0777, true);
            }
            // Unique across runners: CI merges the shards' files into one folder.
            self::$file = rtrim($dir, '/').'/calls-'.getmypid().'-'.bin2hex(random_bytes(4)).'.jsonl';
        }
        file_put_contents(self::$file, json_encode([
            'method' => $method,
            'path' => $path,
            'status' => $status,
            'type' => $type,
            'test' => self::currentTest(),
            'mismatch' => $mismatch,
        ], JSON_UNESCAPED_SLASHES)."\n", FILE_APPEND);
    }

    private static function currentTest(): string
    {
        foreach (debug_backtrace(DEBUG_BACKTRACE_IGNORE_ARGS, 40) as $frame) {
            $class = $frame['class'] ?? '';
            if (str_starts_with($class, 'Tests\\') && str_starts_with($frame['function'], 'test')) {
                return $class.'::'.$frame['function'];
            }
        }

        return '';
    }
}
