<?php

declare(strict_types=1);

namespace Tests\Unit\Http;

use App\Http\Support\ListResponse;
use Illuminate\Http\JsonResponse;
use PHPUnit\Framework\TestCase;

/**
 * Lists answer `{ list: [...] }` (#3085). The lists that had their own key
 * send it too for one release, so a cached older app keeps working (#3120).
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
            ['list' => [], 'nextBefore' => 'v1'],
            $this->body(ListResponse::json([], extra: ['nextBefore' => 'v1'])),
        );
    }

    public function test_the_old_key_carries_the_same_items_for_one_release(): void
    {
        $this->assertSame(
            ['list' => [['id' => 'a']], 'devices' => [['id' => 'a']]],
            $this->body(ListResponse::json([['id' => 'a']], legacy: ['devices' => [['id' => 'a']]])),
        );
    }

    public function test_an_old_wrapper_object_is_sent_unchanged(): void
    {
        $old = ['versions' => [['id' => 'v']], 'nextBefore' => null];

        $this->assertSame(
            ['list' => [['id' => 'v']], 'nextBefore' => null, 'data' => $old],
            $this->body(ListResponse::json([['id' => 'v']], extra: ['nextBefore' => null], legacy: ['data' => $old])),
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
