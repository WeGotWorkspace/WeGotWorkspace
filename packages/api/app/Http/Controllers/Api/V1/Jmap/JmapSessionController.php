<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Jmap;

use App\Http\Middleware\AuthenticateWgwApi;
use App\Services\Guest\ExternalUserGate;
use App\Services\Jmap\Capabilities\JmapCapabilitySet;
use App\Services\Jmap\Guest\GuestJmapGateway;
use App\Services\Jmap\Guest\GuestUploadGate;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Mail\Jmap\MailSessionAccounts;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * JMAP Session resource (RFC 8620 §2).
 *
 * One account per authenticated principal; accountId is the raw username
 * (usernames are a strict subset of the JMAP Id charset — spec §1). All URLs
 * are absolute because the client fetches apiUrl verbatim with no base-URL
 * resolution (spec §2). Capabilities, primaryAccounts, and the session state
 * are derived per domain from JmapCapabilitySet — feature-gated-off domains
 * are simply absent.
 *
 * A guest gets the Session of its guest upload account (#1715), or 403 when
 * its share link does not allow uploads.
 */
final class JmapSessionController
{
    public function __construct(
        private readonly JmapCapabilitySet $capabilities,
        private readonly GuestJmapGateway $guest,
        private readonly GuestUploadGate $guestGate,
        private readonly ExternalUserGate $external,
        private readonly MailSessionAccounts $mail,
    ) {}

    public function __invoke(Request $request): JsonResponse
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        if ((string) $principal['role'] === 'guest') {
            return response()->json($this->guest->session($this->guestGate->open($principal)));
        }
        $username = (string) $principal['username'];
        $base = rtrim(url('/api/v1/jmap'), '/');
        // An invited guest's Session leaves out Mail, Contacts and Availability (Epic #2840).
        $capabilities = $this->capabilities->without($this->external->excludedJmapCapabilities($username));

        $accountCapabilities = $capabilities->accountCapabilities();
        // Mail capabilities sit on the mail accounts only (#401), never on the username account.
        $mail = $this->mail->forUser($username, $accountCapabilities);
        $primary = $capabilities->primaryAccounts($username);
        foreach (JmapCapabilities::MAIL_ACCOUNT_URNS as $urn) {
            unset($primary[$urn]);
            if ($mail['primary'] !== null && isset($accountCapabilities[$urn])) {
                $primary[$urn] = $mail['primary'];
            }
        }

        return response()->json([
            'capabilities' => $capabilities->sessionCapabilities(),
            'accounts' => [
                $username => [
                    'name' => $username,
                    'isPersonal' => true,
                    'isReadOnly' => false,
                    'accountCapabilities' => array_diff_key($capabilities->accountCapabilities($username), array_flip(JmapCapabilities::MAIL_ACCOUNT_URNS)),
                ],
            ] + $mail['accounts'],
            'primaryAccounts' => $primary,
            'username' => $username,
            'apiUrl' => $base,
            'downloadUrl' => $base.'/download/{accountId}/{blobId}/{name}?type={type}',
            'uploadUrl' => $base.'/upload/{accountId}',
            'eventSourceUrl' => $base.'/events/{types}/{closeafter}/{ping}',
            // A mail account added or removed is a Session change too.
            'state' => $capabilities->sessionState().($mail['accounts'] !== [] ? ';m'.substr(sha1(implode(',', array_keys($mail['accounts']))), 0, 8) : ''),
        ]);
    }
}
