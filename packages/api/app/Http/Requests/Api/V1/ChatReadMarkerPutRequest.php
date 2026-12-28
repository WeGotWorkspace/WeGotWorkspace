<?php

declare(strict_types=1);

namespace App\Http\Requests\Api\V1;

use Illuminate\Foundation\Http\FormRequest;

/**
 * Body of `PUT /chat/channels/{id}/read-marker`. `notificationIds` (#2986) are
 * the caller's inbox rows for what the marker covers: they are marked read in
 * the same request, so the reader sends no separate ack or local-ack.
 */
final class ChatReadMarkerPutRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    /** @return array<string, mixed> */
    public function rules(): array
    {
        return [
            'lastReadTs' => ['required', 'string', 'date'],
            'lastReadUid' => ['required', 'string', 'max:26'],
            'notificationIds' => ['sometimes', 'array', 'list', 'max:'.NotificationIdBatchRequest::MAX_IDS],
            'notificationIds.*' => ['required', 'string', 'min:1', 'max:64', 'distinct'],
        ];
    }

    /**
     * @return list<string>
     */
    public function notificationIds(): array
    {
        $ids = $this->validated()['notificationIds'] ?? [];
        if (! is_array($ids)) {
            throw new \LogicException('FormRequest rules did not produce an id list.');
        }

        return array_values(array_map(static fn (mixed $id): string => (string) $id, $ids));
    }
}
