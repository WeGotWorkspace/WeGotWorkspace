{{-- A quiet note: mark + muted text, no box (`ConsentNote` in packages/apps/src/consent-page). --}}
<div class="consent-note" role="note">
    <svg class="consent-note__icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>
    <p class="consent-note__text"><strong class="consent-note__title">{{ $title }}</strong> {{ $message }}</p>
</div>
