<?php

declare(strict_types=1);

namespace Tests\Unit\Contract;

use PHPUnit\Framework\TestCase;
use Tests\Support\Contract\ContractRecorder;
use Tests\Support\Contract\ResponseContract;

/**
 * The check every feature-test response goes through (#3083), against the real
 * contract.
 */
final class ResponseContractTest extends TestCase
{
    private const string LIST = '/tasks/tasklists/{taskListId}';

    public function test_a_documented_error_body_matches(): void
    {
        $this->assertNull(ResponseContract::shared()->mismatch(
            'GET',
            self::LIST,
            404,
            'application/problem+json',
            '{"type":"about:blank","title":"Not Found","status":404,"detail":"Task list not found.","code":"not_found","error":"Task list not found."}',
        ));
    }

    public function test_a_body_that_misses_a_required_property_does_not_match(): void
    {
        $mismatch = ResponseContract::shared()->mismatch('GET', self::LIST, 404, 'application/problem+json', '{}');

        $this->assertNotNull($mismatch);
        $this->assertStringContainsString('type', $mismatch);
    }

    public function test_a_status_the_operation_does_not_document_does_not_match(): void
    {
        $this->assertSame(
            'status 418 is not documented',
            ResponseContract::shared()->mismatch('GET', '/tasks/capabilities', 418, 'application/json', '{}'),
        );
    }

    public function test_a_path_with_a_parameter_resolves_its_schema(): void
    {
        // opis reads a raw `{taskListId}` in a $ref as a URI template.
        $mismatch = ResponseContract::shared()->mismatch('PATCH', self::LIST, 200, 'application/json', '{"unexpected":true}');

        $this->assertNotNull($mismatch);
        $this->assertStringNotContainsString('cannot be used', $mismatch);
    }

    public function test_a_body_that_is_not_json_is_not_schema_checked(): void
    {
        $this->assertNull(ResponseContract::shared()->mismatch('GET', self::LIST, 404, 'text/plain', 'nope'));
    }

    public function test_an_operation_outside_the_contract_is_left_to_the_route_parity_test(): void
    {
        $this->assertNull(ResponseContract::shared()->mismatch('GET', '/not-in-the-contract', 200, 'application/json', '{}'));
    }

    public function test_the_baseline_only_names_operations_in_the_contract(): void
    {
        $contract = ResponseContract::shared();
        $keys = array_keys(ContractRecorder::baselineMismatches());
        $this->assertSame(count($keys), count(array_unique($keys)));
        foreach ($keys as $key) {
            [$method, $path] = explode(' ', $key);
            $this->assertTrue($contract->hasOperation($method, $path), $key);
        }
    }
}
