<?php

declare(strict_types=1);

namespace App\Http\Requests\Api\V1;

use App\Http\Requests\Api\V1\Concerns\NarrowsValidatedInput;
use Illuminate\Foundation\Http\FormRequest;

final class ContactArchivePrepareRequest extends FormRequest
{
    use NarrowsValidatedInput;

    public function authorize(): bool
    {
        return true;
    }

    /** @return array<string, mixed> */
    public function rules(): array
    {
        return ['blobId' => ['required', 'string', 'max:255']];
    }

    public function blobId(): string
    {
        return $this->requiredString($this->validated()['blobId'] ?? null);
    }
}
