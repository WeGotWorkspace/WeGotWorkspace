<?php

declare(strict_types=1);

namespace App\Services\Guest;

use App\Services\MailDelivery\OutboundMessage;
use App\Support\PublicAppUrl;

/**
 * The sign-in link mail for an invited guest (Epic #2840). The token is in the fragment, so it
 * never reaches a server log; the guest page posts it to `auth/guest-sessions`.
 */
final class GuestSignInMailFactory
{
    public function message(string $from, string $to, string $token): OutboundMessage
    {
        $link = PublicAppUrl::to('guest/sign-in').'#token='.$token;

        return new OutboundMessage(
            from: $from,
            to: [$to],
            subject: 'Your WeGotWorkspace sign-in link',
            textBody: implode("\n", [
                'You asked to sign in to the documents that were shared with you.',
                '',
                'Open this link to sign in (it works once, for 15 minutes):',
                $link,
                '',
                'If you did not ask for this, you can ignore this message.',
            ]),
        );
    }
}
