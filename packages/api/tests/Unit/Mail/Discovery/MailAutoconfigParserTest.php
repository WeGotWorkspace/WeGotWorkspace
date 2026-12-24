<?php

declare(strict_types=1);

namespace Tests\Unit\Mail\Discovery;

use App\Services\Mail\Discovery\MailAutoconfigParser;
use App\Services\Mail\Discovery\MailServerCandidate;
use PHPUnit\Framework\TestCase;

final class MailAutoconfigParserTest extends TestCase
{
    public function test_reads_imap_and_smtp_servers_with_tls_and_a_password(): void
    {
        $set = (new MailAutoconfigParser)->parse($this->doc(<<<'XML'
    <incomingServer type="imap">
      <hostname>imap.%EMAILDOMAIN%</hostname><port>993</port><socketType>SSL</socketType>
      <username>%EMAILADDRESS%</username><authentication>password-cleartext</authentication>
    </incomingServer>
    <incomingServer type="imap">
      <hostname>imap.example.net</hostname><port>143</port><socketType>STARTTLS</socketType>
      <username>%EMAILLOCALPART%</username>
    </incomingServer>
    <outgoingServer type="smtp">
      <hostname>smtp.example.net</hostname><port>465</port><socketType>SSL</socketType>
      <username>%EMAILLOCALPART%@mail.%EMAILDOMAIN%</username><authentication>password-encrypted</authentication>
    </outgoingServer>
XML), 'bob@example.net', 'autoconfig');

        $this->assertNotNull($set);
        $this->assertEquals([
            new MailServerCandidate('imap.example.net', 993, 'ssl', 'bob@example.net'),
            new MailServerCandidate('imap.example.net', 143, 'starttls', 'bob'),
        ], $set->imap);
        $this->assertEquals([new MailServerCandidate('smtp.example.net', 465, 'ssl', 'bob@mail.example.net')], $set->smtp);
    }

    public function test_leaves_out_plain_text_oauth_only_pop_and_odd_hosts(): void
    {
        $set = (new MailAutoconfigParser)->parse($this->doc(<<<'XML'
    <incomingServer type="imap">
      <hostname>imap.example.net</hostname><port>143</port><socketType>plain</socketType>
    </incomingServer>
    <incomingServer type="imap">
      <hostname>imap.example.net</hostname><port>993</port><socketType>SSL</socketType>
      <authentication>OAuth2</authentication>
    </incomingServer>
    <incomingServer type="pop3">
      <hostname>pop.example.net</hostname><port>995</port><socketType>SSL</socketType>
    </incomingServer>
    <incomingServer type="imap">
      <hostname>127.0.0.1</hostname><port>993</port><socketType>SSL</socketType>
    </incomingServer>
    <incomingServer type="imap">
      <hostname>imap.example.net</hostname><port>99999</port><socketType>SSL</socketType>
    </incomingServer>
XML), 'bob@example.net', 'autoconfig');

        $this->assertNull($set);
    }

    public function test_refuses_entities_and_anything_that_is_not_a_client_config(): void
    {
        $parser = new MailAutoconfigParser;
        $entity = '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]>'
            .'<clientConfig><emailProvider><incomingServer type="imap"><hostname>&e;</hostname></incomingServer></emailProvider></clientConfig>';

        $this->assertNull($parser->parse($entity, 'bob@example.net', 'autoconfig'));
        $this->assertNull($parser->parse('<html><body>Not found</body></html>', 'bob@example.net', 'autoconfig'));
        $this->assertNull($parser->parse('not xml at all <', 'bob@example.net', 'autoconfig'));
        $this->assertNull($parser->parse('', 'bob@example.net', 'autoconfig'));
    }

    private function doc(string $servers): string
    {
        return '<?xml version="1.0" encoding="UTF-8"?><clientConfig version="1.1"><emailProvider id="example.net">'
            .'<domain>example.net</domain>'.$servers.'</emailProvider></clientConfig>';
    }
}
