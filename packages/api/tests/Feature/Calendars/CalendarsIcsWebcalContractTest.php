<?php

declare(strict_types=1);

namespace Tests\Feature\Calendars;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodDispatcher;
use Tests\Support\OpenApiContract;
use Tests\TestCase;

/**
 * Chunk A contract-first stubs for ICS / webcal subscribe + publish (#602 / #603).
 * Subscriptions moved to JMAP (`CalendarSubscription/*`, #3228); publishing a feed stays REST.
 */
final class CalendarsIcsWebcalContractTest extends TestCase
{
    public function test_openapi_documents_feed_operations_and_no_longer_the_subscription_routes(): void
    {
        $expected = [
            'GET /calendars/{calendarId}/feed' => 'user',
            'POST /calendars/{calendarId}/feed' => 'user',
            'DELETE /calendars/{calendarId}/feed' => 'user',
            'GET /calendars/feeds/{token}' => 'guest',
        ];
        $removed = [
            'GET /calendars/subscriptions',
            'POST /calendars/subscriptions',
            'GET /calendars/subscriptions/{subscriptionId}',
            'DELETE /calendars/subscriptions/{subscriptionId}',
            'POST /calendars/subscriptions/{subscriptionId}/refresh',
        ];

        $accessByOperation = [];
        foreach (OpenApiContract::operationsWithAccess() as $operation) {
            $accessByOperation[$operation['method'].' '.$operation['path']] = $operation['access'];
        }

        foreach ($expected as $operation => $access) {
            $this->assertSame(
                $access,
                $accessByOperation[$operation] ?? null,
                "OpenAPI {$operation} must declare x-wgw-access: {$access}"
            );
        }
        foreach ($removed as $operation) {
            $this->assertArrayNotHasKey($operation, $accessByOperation, "{$operation} moved to JMAP (#3228)");
        }
    }

    public function test_subscriptions_are_jmap_methods_of_the_calendar_settings_capability(): void
    {
        $methods = $this->app->make(JmapMethodDispatcher::class)->methodCapabilities();

        foreach (['get', 'changes', 'set', 'refresh'] as $verb) {
            $this->assertSame(JmapCapabilities::CALENDAR_SETTINGS, $methods['CalendarSubscription/'.$verb] ?? null);
        }
    }

    public function test_calendar_schema_adds_optional_subscription_id_without_changing_is_subscribed(): void
    {
        $calendar = OpenApiContract::loadSpec()['components']['schemas']['Calendar'] ?? null;
        $this->assertIsArray($calendar);

        $required = $calendar['required'] ?? [];
        $this->assertContains('isSubscribed', $required);
        $this->assertNotContains('subscriptionId', $required);

        $isSubscribed = $calendar['properties']['isSubscribed'] ?? null;
        $this->assertIsArray($isSubscribed);
        $this->assertSame('boolean', $isSubscribed['type'] ?? null);

        $subscriptionId = $calendar['properties']['subscriptionId'] ?? null;
        $this->assertIsArray($subscriptionId);
        $this->assertSame(['string', 'null'], $subscriptionId['type'] ?? null);
    }

    public function test_public_feed_documents_text_calendar(): void
    {
        $get = OpenApiContract::paths()['/calendars/feeds/{token}']['get'] ?? null;
        $this->assertIsArray($get);
        $this->assertArrayHasKey('text/calendar', $get['responses']['200']['content'] ?? []);
        $this->assertSame('guest', $get['x-wgw-access'] ?? null);
    }
}
