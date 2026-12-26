<?php

declare(strict_types=1);

namespace Tests\Support;

use App\Http\Support\ApiProblem;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Assert;

/**
 * `$response->assertProblem($error, $code, $message)`: the exact problem details body
 * (#3142) a route sends, named by the fields it had before (`error`, `code` and the
 * realtime `message`). The status comes from the response, the content type must be
 * application/problem+json.
 */
final class ProblemAssertions
{
    private static bool $registered = false;

    public static function register(): void
    {
        if (self::$registered) {
            return;
        }
        self::$registered = true;

        TestResponse::macro('assertProblem', function (string $error, ?string $code = null, ?string $message = null): TestResponse {
            /** @var TestResponse $this */
            Assert::assertStringStartsWith(ApiProblem::CONTENT_TYPE, (string) $this->headers->get('Content-Type'));

            return $this->assertExactJson(ProblemAssertions::expected($this->getStatusCode(), $error, $code, $message));
        });
    }

    /**
     * The body ApiProblem builds; a realtime refusal keeps its code in `error` and its sentence in `message`.
     *
     * @return array<string, mixed>
     */
    public static function expected(int $status, string $error, ?string $code = null, ?string $message = null): array
    {
        $body = ApiProblem::body($status, $message ?? $error, $code);
        $body['error'] = $error;
        if ($message !== null) {
            $body['message'] = $message;
        }

        return $body;
    }
}
