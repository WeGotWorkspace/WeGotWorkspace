<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Models\Principal;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\JmapMethodInterface;
use App\Services\MailDelivery\InvalidOutboundMessageException;
use App\Services\MailDelivery\MailDeliveryService;
use App\Services\MailDelivery\MailDeliveryTestSendRateLimiter;
use App\Services\MailDelivery\OutboundMessage;

/**
 * AdminMailDelivery/test (urn:wgw:jmap:admin, #3231): sends one test message through the
 * configured mail delivery, to `to` or else to the admin's own address. A method, not an
 * object: the answer is the outcome (`accepted`, `status`, `transport`, `at`, `message`), and
 * the stored last test send moves the `AdminSettings` state. Same rate limit as
 * `POST /admin/mail-delivery/test`, which it replaces: past it the method error is `rateLimit`.
 */
final class AdminMailDeliveryTestMethod implements JmapMethodInterface
{
    public function __construct(
        private readonly AdminAccess $access,
        private readonly MailDeliveryService $delivery,
        private readonly MailDeliveryTestSendRateLimiter $rateLimiter,
    ) {}

    public static function name(): string
    {
        return 'AdminMailDelivery/test';
    }

    public static function capability(): string
    {
        return JmapCapabilities::ADMIN;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $this->access->assert($username);
        $to = $args['to'] ?? null;
        if ($to !== null && (! is_string($to) || (trim($to) !== '' && filter_var(trim($to), FILTER_VALIDATE_EMAIL) === false))) {
            throw new JmapMethodException('invalidArguments', 'to must be an email address.');
        }
        if (! $this->rateLimiter->allow($username, (string) (request()->ip() ?? ''))) {
            throw new JmapMethodException('rateLimit', 'Too many email delivery tests. Please try again later.');
        }

        $recipient = trim((string) $to);
        if ($recipient === '') {
            $recipient = trim((string) (Principal::forUsername($username)->email ?? ''));
        }
        $config = $this->delivery->loadConfig();
        $message = new OutboundMessage(
            from: $config->effectiveFrom(),
            to: $recipient !== '' ? [$recipient] : [],
            subject: 'WeGotWorkspace email delivery test',
            textBody: 'This is a test message from your WeGotWorkspace instance. Acceptance by the transport does not mean the message reached an inbox.',
        );

        try {
            return ['accountId' => $username] + $this->delivery->recordTestSend($message, $config);
        } catch (InvalidOutboundMessageException $e) {
            throw new JmapMethodException('invalidArguments', $e->getMessage());
        }
    }
}
