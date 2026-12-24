<?php

declare(strict_types=1);

namespace App\Http\Requests\Api\V1\Federation;

use Illuminate\Foundation\Http\FormRequest;

final class InvitationTeamsRequest extends FormRequest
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
            'teams' => ['present', 'array', 'max:50'],
            'teams.*' => ['string', 'max:63'],
        ];
    }

    /** @return list<string> */
    public function teams(): array
    {
        return array_values(array_map(strval(...), (array) $this->validated()['teams']));
    }
}
