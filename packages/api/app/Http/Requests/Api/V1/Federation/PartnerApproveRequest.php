<?php

declare(strict_types=1);

namespace App\Http\Requests\Api\V1\Federation;

use Illuminate\Foundation\Http\FormRequest;

final class PartnerApproveRequest extends FormRequest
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
            'issuer' => ['required', 'string', 'max:2048'],
        ];
    }
}
