<?php

declare(strict_types=1);

namespace Tests\Unit\Imap;

use App\Services\Imap\ImapClient;
use App\Services\Imap\ImapEndpoint;
use Tests\Support\FakeImapServer;

/** A logged-in client against a fake server, for the IMAP unit tests. */
trait ImapTestEndpoint
{
    private function endpoint(string $security = ImapEndpoint::SECURITY_SSL): ImapEndpoint
    {
        return new ImapEndpoint('imap.example.test', '192.0.2.1', 993, $security);
    }

    private function loggedIn(FakeImapServer $server): ImapClient
    {
        $client = new ImapClient($server);
        $client->connect($this->endpoint(), $server->login, $server->password);

        return $client;
    }

    /** A server with the extensions Dovecot shows after login. */
    private function dovecot(): FakeImapServer
    {
        $server = new FakeImapServer;
        $server->greetingCapabilities = 'IMAP4rev1 LITERAL+ SASL-IR LOGIN-REFERRALS ID ENABLE IDLE AUTH=PLAIN';
        $server->capabilities = 'IMAP4rev1 LITERAL+ ENABLE IDLE NAMESPACE UIDPLUS MOVE CONDSTORE QRESYNC SPECIAL-USE LIST-EXTENDED';

        return $server;
    }

    /**
     * A Cyrus host as the 2026-12-22 spike saw it: almost nothing before
     * login, everything after, LOGINDISABLED listed once authenticated,
     * folders under `INBOX.` and no top-level CREATE.
     */
    private function cyrus(): FakeImapServer
    {
        $server = new FakeImapServer(list: [
            '(\\HasChildren) "." "INBOX"',
            '(\\HasNoChildren) "." "INBOX.Sent"',
            '(\\HasNoChildren) "." "INBOX.Drafts"',
            '(\\HasNoChildren) "." "INBOX.Trash"',
            '(\\HasNoChildren) "." "INBOX.Junk"',
            '(\\HasNoChildren) "." "INBOX.Archive"',
            '(\\HasChildren) "." "INBOX.Clients"',
            '(\\HasNoChildren) "." "INBOX.Clients.Archive"',
        ]);
        $server->greetingCapabilities = 'IMAP4rev1 UIDPLUS IDLE LITERAL+ NAMESPACE';
        $server->capabilities = 'IMAP4rev1 LITERAL+ ID ENABLE LOGINDISABLED NAMESPACE UIDPLUS MOVE CONDSTORE QRESYNC SPECIAL-USE ESEARCH SORT THREAD=REFERENCES OBJECTID';
        $server->namespace = '(("INBOX." ".")) (("user." ".")) (("" "."))';
        $server->createPrefix = 'INBOX.';
        $server->folders = ['INBOX.Sent' => ['uidValidity' => 1797972426, 'messages' => []]];

        return $server;
    }
}
