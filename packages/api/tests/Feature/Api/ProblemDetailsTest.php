<?php

declare(strict_types=1);

namespace Tests\Feature\Api;

use Illuminate\Testing\TestResponse;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Every REST error is RFC 9457 problem details on application/problem+json,
 * with our machine code as `code` and, for one release, the old `error` (#3142).
 */
final class ProblemDetailsTest extends WgwDatabaseTestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        putenv('WGW_DISABLE_LOGIN_THROTTLE=1');
        $_ENV['WGW_DISABLE_LOGIN_THROTTLE'] = '1';
        $this->configureWgwJwtKeys();
        $this->seedWgwUser('alice', displayName: 'Alice');
    }

    public function test_an_api_exception_answers_problem_details(): void
    {
        $response = $this->withBearer($this->issueBearerToken())
            ->getJson('/api/v1/search/results?sources[]=file&cursor=not-a-cursor');

        $this->assertProblem($response, 400, 'bad_request');
        $this->assertSame('cursor is not a cursor from this list.', $response->json('detail'));
    }

    public function test_invalid_input_answers_problem_details(): void
    {
        $response = $this->withBearer($this->issueBearerToken())->getJson('/api/v1/search/results?limit=many');

        $this->assertProblem($response, 400, 'bad_request');
    }

    public function test_a_missing_token_answers_problem_details(): void
    {
        $this->assertProblem($this->getJson('/api/v1/search/results'), 401, 'unauthorized');
    }

    public function test_an_unknown_path_and_a_wrong_method_answer_problem_details(): void
    {
        $token = $this->issueBearerToken();
        $this->assertProblem($this->withBearer($token)->getJson('/api/v1/no-such-thing'), 404, 'not_found');
        $this->assertProblem($this->withBearer($token)->putJson('/api/v1/search/results'), 405, 'method_not_allowed');
    }

    public function test_a_response_built_in_a_controller_answers_problem_details(): void
    {
        $response = $this->postJson('/api/v1/auth/mfa-challenges/nosuchchallenge/replacement', []);

        $this->assertProblem($response, 400, 'bad_request');
        $this->assertSame('Send the code from your authenticator app.', $response->json('detail'));
    }

    private function assertProblem(TestResponse $response, int $status, string $code): void
    {
        $response->assertStatus($status);
        $this->assertStringStartsWith('application/problem+json', (string) $response->headers->get('Content-Type'));
        $body = $response->json();
        $this->assertIsString($body['type'] ?? null);
        $this->assertIsString($body['title'] ?? null);
        $this->assertNotSame('', $body['title']);
        $this->assertSame($status, $body['status'] ?? null);
        $this->assertIsString($body['detail'] ?? null);
        $this->assertNotSame('', $body['detail']);
        $this->assertSame($code, $body['code'] ?? null);
        $this->assertSame($body['detail'], $body['error'] ?? null, 'error keeps the sentence for one release');
    }
}
