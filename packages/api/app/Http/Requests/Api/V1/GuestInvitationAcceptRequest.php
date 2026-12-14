<?php

declare(strict_types=1);

namespace App\Http\Requests\Api\V1;

use Illuminate\Foundation\Http\FormRequest;

/** Body of `POST auth/guest-invitations/accept` (Epic #2840). */
final class GuestInvitationAcceptRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    /**
     * @return array<string, mixed>
     */
    public function rules(): array
    {
        return [
            'token' => ['required', 'string', 'regex:/^[a-f0-9]{64}$/'],
            'displayName' => ['nullable', 'string', 'max:64'],
        ];
    }
}
