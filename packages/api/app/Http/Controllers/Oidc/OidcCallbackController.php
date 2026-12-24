<?php

declare(strict_types=1);

namespace App\Http\Controllers\Oidc;

use App\Http\Controllers\Controller;
use App\Services\Oidc\OidcRelyingParty;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * The one redirect URI of this workspace's relying-party layer. Pre-auth by
 * nature: the provider sends the browser here. It answers through the purpose
 * handler named in the flow; see {@see OidcRelyingParty::complete()}.
 */
final class OidcCallbackController extends Controller
{
    public function __invoke(Request $request, OidcRelyingParty $relyingParty): Response
    {
        return $relyingParty->complete($request);
    }
}
