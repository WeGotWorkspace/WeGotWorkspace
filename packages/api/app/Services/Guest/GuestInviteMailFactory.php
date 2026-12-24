<?php

declare(strict_types=1);

namespace App\Services\Guest;

use App\Services\MailDelivery\OutboundMessage;
use App\Support\PublicAppUrl;

/**
 * The invitation mail to a person from outside (Epic #2840), from the instance mailer in the
 * inviter's name. The token is in the fragment, so it never reaches a server log; the accept
 * page posts it to `auth/guest-invitations/accept`.
 */
final class GuestInviteMailFactory
{
    public static function link(string $token): string
    {
        return PublicAppUrl::to('guest/invitation').'#token='.$token;
    }

    public function message(string $from, string $to, string $inviterName, string $itemName, string $token): OutboundMessage
    {
        return new OutboundMessage(
            from: $from,
            to: [$to],
            subject: $inviterName.' shared "'.$itemName.'" with you',
            textBody: implode("\n", [
                $inviterName.' invited you to "'.$itemName.'" on WeGotWorkspace.',
                '',
                'Open this link to accept (it works once, for 14 days):',
                self::link($token),
                '',
                'You do not need an account or a password. If you did not expect this, you can ignore this message.',
            ]),
        );
    }
}
