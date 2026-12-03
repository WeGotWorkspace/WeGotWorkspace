<?php

declare(strict_types=1);

namespace App\Http\Requests\Api\V1;

use Illuminate\Foundation\Http\FormRequest;

final class ChatFileAccessRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    /** @return array<string, mixed> */
    public function rules(): array
    {
        return [
            'nodeIds' => ['required', 'array', 'list', 'min:1', 'max:10'],
            'nodeIds.*' => ['required', 'string', 'max:64'],
        ];
    }

    /**
     * @return list<string>
     */
    public function nodeIds(): array
    {
        $ids = $this->validated()['nodeIds'] ?? [];

        return array_values(array_filter(is_array($ids) ? $ids : [], is_string(...)));
    }
}
