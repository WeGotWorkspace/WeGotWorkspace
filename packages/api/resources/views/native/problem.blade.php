@extends('consent.layout')

@section('title', 'Authorize app')

@section('content')
    <header class="consent-header-block">
        <h1 class="consent-title">This app cannot be authorized</h1>
    </header>
    <p class="consent-problem" role="alert">{{ $message }}</p>
@endsection
