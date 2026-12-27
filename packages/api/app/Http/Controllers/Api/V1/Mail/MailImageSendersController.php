<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Mail;

use App\Exceptions\ApiHttpException;
use App\Http\Middleware\AuthenticateWgwApi;
use App\Models\MailImageSender;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\DB;

/**
 * Senders whose remote images the caller always loads (#401), "Always from this sender".
 * The list is the caller's own, for every mailbox they read, so each device agrees.
 * An address is only ever in a body, never in a URL: rows are removed by id.
 */
final class MailImageSendersController
{
    /** Enough for years of "Always from this sender"; a cap keeps the list a cheap read. */
    public const MAX_SENDERS = 1000;

    public function index(Request $request): JsonResponse
    {
        $senders = MailImageSender::query()
            ->where('username', $this->username($request))
            ->orderBy('address')
            ->get(['id', 'address'])
            ->map(static fn (MailImageSender $sender): array => ['id' => (string) $sender->id, 'address' => $sender->address])
            ->all();

        return response()->json(['list' => $senders]);
    }

    public function store(Request $request): JsonResponse
    {
        $username = $this->username($request);
        $address = self::address($request->input('address'));
        try {
            // The model lives on the wgw connection, so the transaction has to as well.
            $existing = DB::connection('wgw')->transaction(static function () use ($username, $address): MailImageSender {
                // Lock the caller's rows so concurrent adds count one after the other.
                $rows = MailImageSender::query()->where('username', $username)->lockForUpdate()->get(['id', 'address']);
                $found = $rows->firstWhere('address', $address);
                if ($found !== null) {
                    return $found;
                }
                if ($rows->count() >= self::MAX_SENDERS) {
                    throw new ApiHttpException(422, 'The list of senders is full; remove one first.', 'limit_reached');
                }

                return MailImageSender::query()->create(['username' => $username, 'address' => $address, 'created_at' => time()]);
            });
        } catch (UniqueConstraintViolationException) {
            // Another device added the same sender at the same moment.
            $existing = MailImageSender::query()->where('username', $username)->where('address', $address)->firstOrFail();
        }

        return response()->json(['id' => (string) $existing->id, 'address' => $existing->address]);
    }

    public function destroy(Request $request, string $senderId): Response
    {
        // Someone else's id, one already gone or not a number is the same 204: the caller's list does not have it.
        $username = $this->username($request);
        if (ctype_digit($senderId) && strlen($senderId) <= 18) {
            MailImageSender::query()->where('username', $username)->where('id', (int) $senderId)->delete();
        }

        return response()->noContent();
    }

    private function username(Request $request): string
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        $username = is_array($principal) ? (string) ($principal['username'] ?? '') : '';
        if ($username === '') {
            throw new ApiHttpException(401, 'Sign in first.', 'unauthorized');
        }

        return $username;
    }

    private static function address(mixed $value): string
    {
        $address = is_string($value) ? strtolower(trim($value)) : '';
        if ($address === '' || strlen($address) > 255 || filter_var($address, FILTER_VALIDATE_EMAIL) === false) {
            throw new ApiHttpException(422, 'Give the sender as an email address.', 'invalidProperties', ['address']);
        }

        return $address;
    }
}
