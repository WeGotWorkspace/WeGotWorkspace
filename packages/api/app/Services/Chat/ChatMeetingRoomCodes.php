<?php

declare(strict_types=1);

namespace App\Services\Chat;

use App\Exceptions\ApiHttpException;
use App\Models\CalendarInstance;
use App\Models\ChatChannelMeta;
use App\Services\Calendars\CalendarMeetLinkHref;

/**
 * Room codes and collection URIs of ad-hoc meeting channels: minting, and checking a code the
 * client sends. Split from {@see ChatChannelRepository} to keep that class in size.
 */
final class ChatMeetingRoomCodes
{
    public static function channelUri(string $roomCode): string
    {
        $uri = ChatCollectionUris::PREFIX_CHANNEL.$roomCode;
        if (CalendarInstance::query()->where('uri', $uri)->exists()) {
            throw new ApiHttpException(409, 'Channel id already exists.', 'alreadyExists');
        }

        return $uri;
    }

    /**
     * Ad-hoc meeting id (`xxxx-xxxx-xxxx`). Same alphabet as the client
     * `createMeetRoomCode`, without ambiguous characters.
     */
    public static function mint(): string
    {
        $alphabet = CalendarMeetLinkHref::ROOM_CODE_ALPHABET;
        $last = strlen($alphabet) - 1;
        for ($attempt = 0; $attempt < 8; $attempt++) {
            $raw = '';
            for ($i = 0; $i < 12; $i++) {
                $raw .= $alphabet[random_int(0, $last)];
            }
            $code = substr($raw, 0, 4).'-'.substr($raw, 4, 4).'-'.substr($raw, 8, 4);
            $uri = ChatCollectionUris::PREFIX_CHANNEL.$code;
            $codeTaken = ChatChannelMeta::query()->where('room_code', $code)->exists();
            $uriTaken = CalendarInstance::query()->where('uri', $uri)->exists();
            if (! $codeTaken && ! $uriTaken) {
                return $code;
            }
        }

        throw new ApiHttpException(500, 'Could not allocate a meeting id.', 'server_error');
    }

    /**
     * Ad-hoc meeting invite id shown at create time (`xxxx-xxxx-xxxx`).
     * Unique across meeting channels so guest knock stays on that room.
     *
     * @param  array<string, mixed>  $payload
     */
    public static function fromPayload(array $payload, string $kind): ?string
    {
        if (! array_key_exists('guestRoomCode', $payload) || $payload['guestRoomCode'] === null) {
            return null;
        }
        $code = strtolower(trim((string) $payload['guestRoomCode']));
        if ($code === '') {
            return null;
        }
        if ($kind !== ChatChannelMeta::KIND_MEETING) {
            throw new ApiHttpException(
                400,
                'guestRoomCode is only valid for meeting channels.',
                'invalidProperties',
                ['guestRoomCode'],
            );
        }
        if (preg_match(CalendarMeetLinkHref::ROOM_CODE_PATTERN, $code) !== 1) {
            throw new ApiHttpException(
                400,
                'guestRoomCode must be an ad-hoc room code.',
                'invalidProperties',
                ['guestRoomCode'],
            );
        }
        if (ChatChannelMeta::query()->where('room_code', $code)->exists()) {
            throw new ApiHttpException(409, 'Meeting room code already exists.', 'alreadyExists');
        }

        return $code;
    }
}
