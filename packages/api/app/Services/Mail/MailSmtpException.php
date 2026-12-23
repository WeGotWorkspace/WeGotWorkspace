<?php

declare(strict_types=1);

namespace App\Services\Mail;

/** An SMTP failure with a stable code for the API (`smtp_auth_failed`, …). */
final class MailSmtpException extends \RuntimeException
{
    public const AUTH_FAILED = 'smtp_auth_failed';

    public const CONNECT_FAILED = 'smtp_connect_failed';

    public const TLS_FAILED = 'tls_failed';

    public const HOST_NOT_ALLOWED = 'host_not_allowed';

    public const REJECTED = 'smtp_rejected';

    public function __construct(public readonly string $errorCode, string $message = '')
    {
        parent::__construct($message !== '' ? $message : $errorCode);
    }
}
