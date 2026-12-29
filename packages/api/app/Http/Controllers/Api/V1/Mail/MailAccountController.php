<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Mail;

use App\Exceptions\ApiHttpException;
use App\Http\Middleware\AuthenticateWgwApi;
use App\Models\MailAccount;
use App\Services\Mail\MailAccountAccess;
use App\Services\Mail\MailAccountDiscoveryPayload;
use App\Services\Mail\MailAccountPayload;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;

/**
 * The caller's own mail account (`/mail/account`) and a Team's mail account
 * (`/teams/{teamSlug}/mail/account`, Team admins only; a Team the caller may not
 * manage answers like an unknown Team) (#401).
 */
final class MailAccountController
{
    public function __construct(
        private readonly MailAccountPayload $payload,
        private readonly MailAccountAccess $access,
        private readonly MailAccountDiscoveryPayload $discovery,
    ) {}

    public function show(Request $request, ?string $teamSlug = null): JsonResponse
    {
        [$type, $owner] = $this->owner($request, $teamSlug);

        return response()->json($this->payload->show($type, $owner));
    }

    public function update(Request $request, ?string $teamSlug = null): JsonResponse
    {
        [$type, $owner] = $this->owner($request, $teamSlug);
        $body = json_decode((string) $request->getContent(), true);

        return response()->json($this->payload->update($type, $owner, $body));
    }

    /** Find the servers from the address and password, or from two typed host names, and connect. */
    public function discover(Request $request, ?string $teamSlug = null): JsonResponse
    {
        [$type, $owner] = $this->owner($request, $teamSlug);
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        $body = json_decode((string) $request->getContent(), true);

        return response()->json($this->discovery->discover($type, $owner, (string) $principal['username'], $body));
    }

    /** The Drive folder attachments save into (`{folderId}` or `{folderId: null}`). */
    public function driveFolder(Request $request, ?string $teamSlug = null): JsonResponse
    {
        [$type, $owner] = $this->owner($request, $teamSlug);
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        $body = json_decode((string) $request->getContent(), true);

        return response()->json($this->payload->chooseDriveFolder($type, $owner, (string) $principal['username'], $body));
    }

    public function test(Request $request, ?string $teamSlug = null): JsonResponse
    {
        [$type, $owner] = $this->owner($request, $teamSlug);

        return response()->json($this->payload->test($type, $owner));
    }

    public function destroy(Request $request, ?string $teamSlug = null): Response
    {
        [$type, $owner] = $this->owner($request, $teamSlug);
        $this->payload->delete($type, $owner);

        return response()->noContent();
    }

    /** @return array{string, string} */
    private function owner(Request $request, ?string $teamSlug): array
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        $username = (string) $principal['username'];
        if ($teamSlug === null) {
            return [MailAccount::OWNER_USER, $username];
        }
        if (! $this->access->mayManageTeamAccount($username, $teamSlug)) {
            throw new ApiHttpException(404, 'Team not found.', 'not_found');
        }

        return [MailAccount::OWNER_TEAM, $teamSlug];
    }
}
