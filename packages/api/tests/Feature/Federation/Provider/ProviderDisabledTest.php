<?php

declare(strict_types=1);

namespace Tests\Feature\Federation\Provider;

final class ProviderDisabledTest extends ProviderTestCase
{
    public function test_switch_is_off_by_default(): void
    {
        $this->assertFalse($this->settings()->isEnabled());
    }

    public function test_every_protocol_endpoint_answers_not_enabled_while_off(): void
    {
        $this->getJson('/.well-known/openid-configuration')->assertNotFound()->assertJsonPath('error', 'not_enabled');
        $this->get('/oidc/authorize?client_id=x')->assertNotFound()->assertJsonPath('error', 'not_enabled');
        $this->postJson('/oidc/token', ['grant_type' => 'authorization_code'])->assertNotFound()->assertJsonPath('error', 'not_enabled');
        $this->get('/oidc/logout')->assertNotFound()->assertJsonPath('error', 'not_enabled');
        $this->get('/oidc/consent?request=x')->assertNotFound()->assertJsonPath('error', 'not_enabled');
        $this->postJson('/oidc/consent', [])->assertNotFound()->assertJsonPath('error', 'not_enabled');
    }

    public function test_switching_off_again_closes_the_endpoints(): void
    {
        $this->enableProvider();
        $this->getJson('/.well-known/openid-configuration')->assertOk();
        $this->settings()->setEnabled(false);
        $this->getJson('/.well-known/openid-configuration')->assertNotFound();
    }
}
