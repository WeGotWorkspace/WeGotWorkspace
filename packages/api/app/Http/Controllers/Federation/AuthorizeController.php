<?php

declare(strict_types=1);

namespace App\Http\Controllers\Federation;

use App\Services\Federation\Provider\AuthorizeFlow;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

final class AuthorizeController
{
    public function __invoke(Request $request, AuthorizeFlow $flow): Response
    {
        $response = $flow->start($request);
        $response->headers->set('Cache-Control', 'no-store');
        $response->headers->set('Referrer-Policy', 'no-referrer');

        return $response;
    }
}
