<?php

declare(strict_types=1);

namespace Tests\Unit\Http;

use App\Http\Support\ListResponse;
use Illuminate\Http\JsonResponse;
use PHPUnit\Framework\TestCase;

/**
 * Lists answer `{ list: [...] }` (#3085); the old per-list keys are gone (#3146).
 */
final class ListResponseTest extends TestCase
{
    public function test_a_list_is_under_list(): void
    {
        $this->assertSame(['list' => [['id' => 'a']]], $this->body(ListResponse::json([['id' => 'a']])));
    }

    public function test_paging_fields_sit_next_to_the_list(): void
    {
        $this->assertSame(
            ['list' => [], 'nextCursor' => 'v1'],
            $this->body(ListResponse::json([], extra: ['nextCursor' => 'v1'])),
        );
    }

    public function test_an_empty_list_is_an_array_not_an_object(): void
    {
        $this->assertSame('{"list":[]}', ListResponse::json([])->getContent());
    }

    /**
     * @return array<string, mixed>
     */
    private function body(JsonResponse $response): array
    {
        $decoded = json_decode((string) $response->getContent(), true);
        $this->assertIsArray($decoded);

        return $decoded;
    }
}
