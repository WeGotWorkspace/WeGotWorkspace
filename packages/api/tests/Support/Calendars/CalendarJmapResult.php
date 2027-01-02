<?php

declare(strict_types=1);

namespace Tests\Support\Calendars;

use Illuminate\Http\JsonResponse;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Assert;
use Symfony\Component\HttpFoundation\Response;

/**
 * The outcome of one {@see CalendarExtrasJmapClient} call: a REST-shaped body when it
 * worked, or the JMAP refusal when it did not (#3170 chunk F; calendar settings and inbox since #3228).
 *
 * A refusal is one of three kinds, all read through {@see self::error()}:
 * a SetError (`notCreated`/`notUpdated`/`notDestroyed`, or an id in
 * `notFound` of a `/get`, shaped `{type: notFound}`), a method-level error
 * (`["error", {type}]`), or a request the JMAP endpoint itself refused
 * (HTTP status other than 200; `type` is the problem type URN).
 *
 * The REST-shaped body sits in a TestResponse, so `assertJsonPath`,
 * `assertJsonCount` and the other JSON assertions read it as they read a REST
 * response. They first assert that the call worked. The write's `X-Wgw-*`
 * response headers (such as X-Wgw-Notified) are on it too.
 *
 * @mixin TestResponse<Response>
 */
final class CalendarJmapResult
{
    /** @var TestResponse<Response> */
    private readonly TestResponse $body;

    /**
     * @param  array<string, mixed>  $rest  the REST-shaped body (empty on a refusal)
     * @param  array<string, mixed>|null  $error  the refusal; null when the call worked
     * @param  array<string, mixed>  $jmap  the raw JMAP response of the write or read
     * @param  array<string, list<string|null>>  $headers  HTTP headers of the write's `/jmap` response (e.g. X-Wgw-Notified)
     */
    public function __construct(
        array $rest,
        private readonly ?array $error,
        private readonly array $jmap = [],
        private readonly int $httpStatus = 200,
        array $headers = [],
    ) {
        $response = new JsonResponse($rest === [] ? new \stdClass : $rest);
        foreach ($headers as $name => $values) {
            if (str_starts_with(strtolower((string) $name), 'x-wgw-')) {
                $response->headers->set((string) $name, $values);
            }
        }
        $this->body = TestResponse::fromBaseResponse($response);
    }

    public function succeeded(): bool
    {
        return $this->error === null;
    }

    /** Asserts the call worked (REST 200/201/204). */
    public function assertSucceeded(): self
    {
        Assert::assertNull($this->error, 'Expected the JMAP call to work, got: '.json_encode($this->error));

        return $this;
    }

    /**
     * Asserts the call was refused with this SetError or method error type
     * (`notFound`, `forbidden`, `invalidProperties`, `wgw:etagMismatch`, ...),
     * and with this description when one is given (the REST error text).
     */
    public function assertSetError(string $type, ?string $description = null): self
    {
        Assert::assertNotNull($this->error, 'Expected the SetError '.$type.', but the JMAP call worked.');
        Assert::assertSame($type, $this->error['type'] ?? null, 'Unexpected JMAP refusal: '.json_encode($this->error));
        if ($description !== null) {
            Assert::assertSame($description, $this->error['description'] ?? null);
        }

        return $this;
    }

    /** Asserts the call was refused, whatever the type. */
    public function assertRefused(): self
    {
        Assert::assertNotNull($this->error, 'Expected the JMAP call to be refused, but it worked.');

        return $this;
    }

    /** @return array<string, mixed>|null */
    public function error(): ?array
    {
        return $this->error;
    }

    /** The HTTP status of the `/jmap` request (200 unless the endpoint refused the whole request). */
    public function httpStatus(): int
    {
        return $this->httpStatus;
    }

    /** @return array<string, mixed> */
    public function jmap(): array
    {
        return $this->jmap;
    }

    public function json(?string $key = null): mixed
    {
        return $this->body->json($key);
    }

    /** `headers` reads the REST-shaped response's headers, as on a TestResponse. */
    public function __get(string $name): mixed
    {
        return $this->body->{$name};
    }

    /**
     * @param  list<mixed>  $arguments
     */
    public function __call(string $method, array $arguments): mixed
    {
        // The REST-shaped body always answers 200: a status read would hide a SetError.
        Assert::assertNotContains($method, ['status', 'getStatusCode'], 'Use succeeded(), assertSucceeded() or assertSetError() on a JMAP result.');

        if (str_starts_with($method, 'assert')) {
            $this->assertSucceeded();
        }
        $result = $this->body->{$method}(...$arguments);

        return $result instanceof TestResponse ? $this : $result;
    }
}
