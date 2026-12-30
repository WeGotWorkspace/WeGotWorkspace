<?php

declare(strict_types=1);

namespace Tests\Support;

use App\Http\Support\ApiProblem;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Assert;

/**
 * `$response->assertProblem($error, $code, $message)`: the exact problem details body
 * (#3142) a route sends. `$error` is the `detail` (on the realtime routes the code, the
 * detail when there is no sentence), `$message` the realtime sentence that becomes the
 * `detail`. The status comes from the response, the content type must be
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
     * The body ApiProblem builds.
     *
     * @return array<string, mixed>
     */
    public static function expected(int $status, string $error, ?string $code = null, ?string $message = null): array
    {
        return ApiProblem::body($status, $message ?? $error, $code);
    }
}
