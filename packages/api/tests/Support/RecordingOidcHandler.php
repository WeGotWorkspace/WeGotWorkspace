<?php

declare(strict_types=1);

namespace Tests\Support;

use App\Services\Oidc\OidcFlowContext;
use App\Services\Oidc\OidcPurposeHandler;
use App\Services\Oidc\OidcVerifiedSignIn;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * Purpose handler that records what the layer hands over.
 */
final class RecordingOidcHandler implements OidcPurposeHandler
{
    /** @var list<OidcVerifiedSignIn> */
    public array $completed = [];

    /** @var list<array{reason: string, flow: OidcFlowContext|null}> */
    public array $failures = [];

    public function __construct(private readonly string $purpose = 'test', private readonly ?string $secret = null) {}

    public function purpose(): string
    {
        return $this->purpose;
    }

    public function clientSecret(OidcFlowContext $flow): ?string
    {
        return $this->secret;
    }

    public function complete(OidcVerifiedSignIn $signIn, Request $request): Response
    {
        $this->completed[] = $signIn;

        return redirect('/done');
    }

    public function fail(string $reason, ?OidcFlowContext $flow, Request $request): Response
    {
        $this->failures[] = ['reason' => $reason, 'flow' => $flow];

        return response('Sign-in did not work.', 400);
    }

    public function lastFailureReason(): ?string
    {
        return $this->failures === [] ? null : $this->failures[array_key_last($this->failures)]['reason'];
    }
}
