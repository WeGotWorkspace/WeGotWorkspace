<?php

declare(strict_types=1);

namespace App\Http\Controllers\Federation;

use App\Services\Federation\Provider\LogoutEndpoint;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

final class LogoutController
{
    public function __invoke(Request $request, LogoutEndpoint $logout): Response
    {
        return $logout->handle($request);
    }
}
