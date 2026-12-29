<?php

declare(strict_types=1);

namespace App\Services\Mail;

use App\Models\MailAccount;
use App\Services\Calendars\Imip\ImipEndpointResolver;
use App\Services\Imap\ImapClient;
use App\Services\Imap\ImapTransport;
use Illuminate\Contracts\Container\Container;

/**
 * Opens IMAP sessions for mail accounts. One session per request or per
 * scheduler run per account, opened lazily and closed by the caller.
 */
class MailImapSessions
{
    public function __construct(
        private readonly ImipEndpointResolver $resolver,
        private readonly MailAccountStore $store,
        private readonly Container $container,
    ) {}

    /** Log in with explicit settings (the connection test before anything is stored). */
    public function connectWith(MailServerSettings $imap): ImapClient
    {
        $endpoint = $this->resolver->resolve($imap->host, $imap->port, $imap->security);
        $client = new ImapClient($this->container->make(ImapTransport::class));
        $client->connect($endpoint, $imap->login, $imap->password);

        return $client;
    }

    public function open(MailAccount $account): ImapClient
    {
        return $this->connectWith($this->store->imap($account));
    }
}
