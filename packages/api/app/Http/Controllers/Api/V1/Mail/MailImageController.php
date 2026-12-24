<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Mail;

use App\Exceptions\ApiHttpException;
use App\Http\Middleware\AuthenticateWgwApi;
use App\Services\Mail\Images\MailImageProxy;
use App\Services\Mail\Images\MailImageSigner;
use App\Services\Mail\Images\MailRemoteImageUrls;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\BinaryFileResponse;

/**
 * GET mail/images?url=…&sig=… (#401): a remote image of a message, through the server's proxy
 * and cache. Only URLs the server signed for this user in `Email/get` (`remoteImages`) are
 * fetched. The answer is private to the browser and kept for 30 days: the URL is the same each
 * time the message opens, so reopening it costs no request.
 */
final class MailImageController
{
    public const BROWSER_MAX_AGE = 30 * 86_400;

    public function __construct(
        private readonly MailImageSigner $signer,
        private readonly MailImageProxy $proxy,
    ) {}

    public function show(Request $request): BinaryFileResponse
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        $username = is_array($principal) ? (string) ($principal['username'] ?? '') : '';
        $url = MailRemoteImageUrls::normalize((string) $request->query('url', ''));
        $signature = (string) $request->query('sig', '');
        if ($username === '' || $url === null || ! $this->signer->valid($username, $url, $signature)) {
            throw new ApiHttpException(404, 'not_found', 'The image could not be loaded.');
        }
        $image = $this->proxy->image($url);
        if ($image === null) {
            throw new ApiHttpException(404, 'not_found', 'The image could not be loaded.');
        }

        $response = new BinaryFileResponse($image['path'], 200, [
            'Content-Type' => $image['type'],
            'X-Content-Type-Options' => 'nosniff',
            'Content-Security-Policy' => "default-src 'none'; sandbox",
            'Cross-Origin-Resource-Policy' => 'same-origin',
            'Referrer-Policy' => 'no-referrer',
        ], false);
        $response->setCache(['private' => true, 'max_age' => self::BROWSER_MAX_AGE, 'immutable' => true]);

        return $response;
    }
}
