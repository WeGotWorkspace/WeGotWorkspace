<?php

declare(strict_types=1);

namespace App\Http\Requests\Api\V1\Federation;

use Illuminate\Foundation\Http\FormRequest;

final class PartnerCreateRequest extends FormRequest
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
            'address' => ['required', 'string', 'max:255'],
            'registration' => ['sometimes', 'string', 'in:metadata_document,manual'],
            'clientId' => ['sometimes', 'nullable', 'string', 'max:255'],
            'clientSecret' => ['sometimes', 'nullable', 'string', 'max:1024'],
        ];
    }
}
