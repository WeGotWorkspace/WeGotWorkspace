<?php

declare(strict_types=1);

namespace App\Services\Mail;

use Symfony\Component\Mailer\Transport\Smtp\EsmtpTransport;

/** Symfony's ESMTP transport, telling whether the server offered AUTH after EHLO. */
final class MailEsmtpTransport extends EsmtpTransport
{
    public function offersAuth(): bool
    {
        return array_key_exists('AUTH', $this->getCapabilities());
    }
}
