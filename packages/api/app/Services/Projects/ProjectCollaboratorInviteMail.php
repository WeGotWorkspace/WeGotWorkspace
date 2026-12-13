<?php

declare(strict_types=1);

namespace App\Services\Projects;

use App\Services\Guest\GuestSignInLinks;
use App\Services\MailDelivery\InvalidOutboundMessageException;
use App\Services\MailDelivery\MailDeliveryService;
use App\Services\MailDelivery\OutboundMessage;
use App\Support\PublicAppUrl;
use Illuminate\Support\Facades\Log;

use function Illuminate\Support\defer;

/**
 * The mail an invited guest gets when a team admin adds them to a Project (Epic #2841). It holds
 * a guest sign-in link (#2840): single use, 15 minutes. After that the guest asks for a new link
 * on the guest sign-in page with the same address. The link is never returned to the team admin:
 * it signs in as the guest, who may already hold other people's grants.
 */
final class ProjectCollaboratorInviteMail
{
    public function __construct(
        private readonly MailDeliveryService $mailDelivery,
        private readonly GuestSignInLinks $links,
    ) {}

    /** Whether this instance can send the mail at all: mail submission and a public URL. */
    public function canSend(): bool
    {
        return (bool) ($this->mailDelivery->adminState()['capability']['canSubmit'] ?? false)
            && PublicAppUrl::isConfigured();
    }

    /** Sends after the response, so a slow mail server does not hold the team admin's request. */
    public function sendLater(string $email, string $username, string $projectName, string $invitedByName): void
    {
        defer(fn () => $this->send($email, $username, $projectName, $invitedByName));
    }

    private function send(string $email, string $username, string $projectName, string $invitedByName): void
    {
        $config = $this->mailDelivery->loadConfig();
        $token = $this->links->issuePending($username);
        $link = PublicAppUrl::to('guest/sign-in').'#token='.$token;
        try {
            $result = $this->mailDelivery->send(new OutboundMessage(
                from: $config->effectiveFrom(),
                to: [$email],
                subject: $invitedByName.' added you to "'.$projectName.'"',
                textBody: implode("\n", [
                    $invitedByName.' added you to the project "'.$projectName.'" as a collaborator from outside the organization.',
                    '',
                    'Open this link to sign in (it works once, for 15 minutes):',
                    $link,
                    '',
                    'When it has expired, ask for a new link on the sign-in page with this email address.',
                ]),
            ), $config);
        } catch (InvalidOutboundMessageException) {
            $this->links->discard($token);
            Log::warning('project-collaborator-invite.skipped', ['reason' => 'invalid_recipient']);

            return;
        }

        if ($result->accepted) {
            $this->links->supersede($username, $token);
        } else {
            $this->links->discard($token);
        }

        Log::info('project-collaborator-invite.delivery', $result->toArray());
    }
}
