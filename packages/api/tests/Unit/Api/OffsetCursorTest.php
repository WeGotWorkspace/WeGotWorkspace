<?php

declare(strict_types=1);

namespace Tests\Unit\Api;

use App\Exceptions\ApiHttpException;
use App\Http\Support\OffsetCursor;
use PHPUnit\Framework\TestCase;

final class OffsetCursorTest extends TestCase
{
    public function test_a_cursor_comes_back_as_its_position(): void
    {
        $this->assertSame(0, OffsetCursor::decode(null));
        $this->assertSame(0, OffsetCursor::decode(''));
        $this->assertSame(50, OffsetCursor::decode(OffsetCursor::encode(50)));
        $this->assertMatchesRegularExpression('/^[A-Za-z0-9_-]+$/', OffsetCursor::encode(123456));
    }

    public function test_a_value_that_is_not_a_cursor_is_refused(): void
    {
        foreach (['40', 'bm9wZQ', base64_encode('o:-1'), base64_encode('o:01'), ['x']] as $bad) {
            try {
                OffsetCursor::decode($bad);
                $this->fail('accepted '.json_encode($bad));
            } catch (ApiHttpException $e) {
                $this->assertSame(400, $e->getStatusCode());
            }
        }
    }
}
