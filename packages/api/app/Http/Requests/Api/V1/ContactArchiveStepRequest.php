<?php

declare(strict_types=1);

namespace App\Http\Requests\Api\V1;

use App\Http\Requests\Api\V1\Concerns\NarrowsValidatedInput;
use Illuminate\Foundation\Http\FormRequest;

final class ContactArchiveStepRequest extends FormRequest
{
    use NarrowsValidatedInput;

    public function authorize(): bool
    {
        return true;
    }

    /** @return array<string, mixed> */
    public function rules(): array
    {
        return [
            'sourceId' => ['required', 'string', 'max:64', 'regex:/^[A-Za-z0-9-]+$/'],
            'addressBookId' => ['required', 'string', 'max:255'],
            'cursor' => ['sometimes', 'nullable', 'string', 'max:64', 'regex:/^[cg]:\d+$/'],
        ];
    }

    public function sourceId(): string
    {
        return $this->requiredString($this->validated()['sourceId'] ?? null);
    }

    public function addressBookId(): string
    {
        return $this->requiredString($this->validated()['addressBookId'] ?? null);
    }

    public function cursor(): ?string
    {
        return $this->nullableString($this->validated()['cursor'] ?? null);
    }
}
