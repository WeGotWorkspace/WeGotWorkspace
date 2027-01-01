<?php

declare(strict_types=1);

namespace Tests\Feature\Admin;

use App\Models\AppSetting;
use App\Services\MailDelivery\DeliveryResult;
use App\Services\MailDelivery\MailDeliveryConfig;
use App\Services\Settings\SettingKeys;
use Illuminate\Support\Facades\Mail;
use Tests\Support\AdminOverJmap;
use Tests\Support\AdminTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

final class AdminMailDeliveryTest extends WgwDatabaseTestCase
{
    use AdminOverJmap;
    use AdminTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpAdminFixtures();
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_admin_state_exposes_mail_delivery_without_password_or_available(): void
    {
        $token = $this->adminBearerToken();
        $response = $this->adminSettingsResponse($token);
        $response->assertOk()
            ->assertJsonPath('mailDelivery.config.transport', 'auto')
            ->assertJsonPath('mailDelivery.config.from', '')
            ->assertJsonPath('mailDelivery.config.smtpPasswordSet', false)
            ->assertJsonPath('mailDelivery.lastTestSend', null)
            ->assertJsonPath('mailDelivery.capability.probes.fromConfigured', false);

        $json = $response->json('mailDelivery');
        $this->assertIsArray($json);
        $capability = $json['capability'];
        $this->assertIsArray($capability);
        $this->assertSame(
            (bool) $capability['canSubmit'],
            (bool) $capability['probes']['phpMailAvailable']
            || (bool) $capability['probes']['sendmailAvailable']
            || (bool) $capability['probes']['smtpEligible'],
        );
        $this->assertArrayNotHasKey('available', $json);
        $this->assertArrayNotHasKey('smtpPassword', $json['config']);
        $encoded = (string) $response->getContent();
        $this->assertStringNotContainsString('smtpPassword":', $encoded);
    }

    public function test_put_persists_delivery_settings_and_omitted_password_keeps_secret(): void
    {
        $token = $this->adminBearerToken();

        $this->adminSettingsPut($token, [
            'values' => [
                SettingKeys::MAIL_DELIVERY_FROM => 'ops@example.test',
                SettingKeys::MAIL_DELIVERY_TRANSPORT => MailDeliveryConfig::TRANSPORT_PHP,
                SettingKeys::MAIL_DELIVERY_SMTP_HOST => 'smtp.example.test',
                SettingKeys::MAIL_DELIVERY_SMTP_PORT => 587,
                SettingKeys::MAIL_DELIVERY_SMTP_SECURITY => 'starttls',
                SettingKeys::MAIL_DELIVERY_SMTP_USERNAME => 'relay',
                SettingKeys::MAIL_DELIVERY_SMTP_PASSWORD => 'super-secret',
            ],
        ])
            ->assertOk();

        $state = $this->adminSettingsResponse($token);
        $state->assertOk()
            ->assertJsonPath('mailDelivery.config.from', 'ops@example.test')
            ->assertJsonPath('mailDelivery.config.smtpUsername', 'relay')
            ->assertJsonPath('mailDelivery.config.smtpPasswordSet', true)
            ->assertJsonPath('mailDelivery.capability.canSubmit', true);
        $this->assertStringNotContainsString('super-secret', (string) $state->getContent());
        $stored = (string) AppSetting::getValue(SettingKeys::MAIL_DELIVERY_SMTP_PASSWORD, '');
        $this->assertNotSame('', $stored);
        $this->assertNotSame('super-secret', $stored);

        $this->adminSettingsPut($token, [
            'values' => [
                SettingKeys::MAIL_DELIVERY_FROM => 'noreply@example.test',
                SettingKeys::MAIL_DELIVERY_SMTP_PASSWORD => '',
            ],
        ])
            ->assertOk();

        $this->adminSettingsResponse($token)
            ->assertOk()
            ->assertJsonPath('mailDelivery.config.from', 'noreply@example.test')
            ->assertJsonPath('mailDelivery.config.smtpPasswordSet', true);
    }

    public function test_clear_smtp_password_and_conflict(): void
    {
        $token = $this->adminBearerToken();
        $this->adminSettingsPut($token, [
            'values' => [
                SettingKeys::MAIL_DELIVERY_FROM => 'ops@example.test',
                SettingKeys::MAIL_DELIVERY_SMTP_PASSWORD => 'keep-me',
            ],
        ])
            ->assertOk();

        $this->adminSettingsPut($token, [
            'values' => [
                SettingKeys::MAIL_DELIVERY_SMTP_PASSWORD => 'new-secret',
            ],
            'clearSmtpPassword' => true,
        ])
            ->assertStatus(400);

        $this->adminSettingsPut($token, [
            'values' => [
                SettingKeys::MAIL_DELIVERY_FROM => 'ops@example.test',
            ],
            'clearSmtpPassword' => true,
        ])
            ->assertOk();

        $this->adminSettingsResponse($token)
            ->assertOk()
            ->assertJsonPath('mailDelivery.config.smtpPasswordSet', false);
    }

    public function test_test_send_uses_same_send_path(): void
    {
        Mail::fake();
        $token = $this->adminBearerToken();
        $this->adminSettingsPut($token, [
            'values' => [
                SettingKeys::MAIL_DELIVERY_FROM => 'ops@example.test',
                SettingKeys::MAIL_DELIVERY_TRANSPORT => MailDeliveryConfig::TRANSPORT_PHP,
            ],
        ])
            ->assertOk();

        $this->adminMailTest($token, ['to' => 'alice@example.test'])
            ->assertOk()
            ->assertJsonPath('accepted', true)
            ->assertJsonPath('status', DeliveryResult::ACCEPTED_BY_TRANSPORT);

        $testJson = $this->adminSettingsResponse($token)
            ->json('mailDelivery.lastTestSend');
        $this->assertIsArray($testJson);
        $this->assertArrayNotHasKey('available', $testJson);

        $this->adminSettingsResponse($token)
            ->assertOk()
            ->assertJsonPath('mailDelivery.lastTestSend.status', DeliveryResult::ACCEPTED_BY_TRANSPORT)
            ->assertJsonPath('mailDelivery.lastTestSend.accepted', true);
    }

    public function test_test_send_without_from_uses_placeholder(): void
    {
        Mail::fake();
        $token = $this->adminBearerToken();
        $this->adminSettingsPut($token, [
            'values' => [
                SettingKeys::MAIL_DELIVERY_TRANSPORT => MailDeliveryConfig::TRANSPORT_PHP,
            ],
        ])
            ->assertOk();

        $this->adminMailTest($token, ['to' => 'alice@example.test'])
            ->assertOk()
            ->assertJsonPath('accepted', true)
            ->assertJsonPath('status', DeliveryResult::ACCEPTED_BY_TRANSPORT);

        $this->adminSettingsResponse($token)
            ->assertOk()
            ->assertJsonPath('mailDelivery.config.from', '')
            ->assertJsonPath('mailDelivery.capability.probes.fromConfigured', false)
            ->assertJsonPath('mailDelivery.capability.canSubmit', true);
    }
}
