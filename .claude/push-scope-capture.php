<?php
// Helper for PR #1729: runs the real push sweep on the test install with a
// sender that only records (answers 201), and prints who would get what.
declare(strict_types=1);
$root = (getenv('WGW_TEST_WT') ?: '/Users/woutervroege/Sites/sabre-installer-test').'/packages/api';
require $root.'/vendor/autoload.php';
$app = require $root.'/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
$app->instance(App\Services\Notify\WebPushSender::class, new class implements App\Services\Notify\WebPushSender {
    public function send(string $endpoint, string $p256dh, string $auth, string $payload, array $vapid): int
    {
        $p = json_decode($payload, true);
        printf("%-28s scope %-9s navigate %-26s %s\n", '…'.substr($endpoint, -24), $p['scope'] ?? '-', $p['navigate'] ?? '-', $p['title'] ?? '');
        return 201;
    }
});
$app->forgetInstance(App\Services\Notify\VapidPushService::class);
$app->make(App\Services\Notify\VapidPushService::class)->sweepDue();
