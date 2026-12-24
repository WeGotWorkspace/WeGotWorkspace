<?php

declare(strict_types=1);

namespace App\Http\Requests\Api\V1;

use App\Services\Auth\AppPasswordScope;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

final class AppPasswordCreateRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    protected function prepareForValidation(): void
    {
        $name = $this->input('name');
        if (is_string($name)) {
            $this->merge(['name' => trim($name)]);
        }
    }

    /**
     * @return array<string, mixed>
     */
    public function rules(): array
    {
        return [
            'name' => ['required', 'string', 'max:60'],
            // One of the two, decided by the controller: `code` when the
            // caller has two-factor on, `currentPassword` otherwise.
            'currentPassword' => ['sometimes', 'nullable', 'string', 'max:4096'],
            'code' => ['sometimes', 'nullable', 'string', 'max:32'],
            // What the password may reach (#2511). Left out: everything, as before.
            'scope' => ['sometimes', 'nullable', 'array'],
            // Null or left out: every app. Otherwise the apps the password may reach.
            'scope.apps' => ['sometimes', 'nullable', 'array', 'min:1'],
            'scope.apps.*' => ['string', 'distinct', Rule::in(AppPasswordScope::APPS)],
            // Null or left out: everyone's things. `personal`, or `group-{slug}` for one Team.
            'scope.owner' => ['sometimes', 'nullable', 'string', 'max:200'],
        ];
    }
}
