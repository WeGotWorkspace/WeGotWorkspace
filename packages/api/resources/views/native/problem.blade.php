@extends('mcp.layout')

@section('title', 'Authorize app')
@section('mainClass', 'mcp-shell')

@section('content')
    <header class="mcp-header">
        <h1 class="mcp-title">This app cannot be authorized</h1>
        <p class="mcp-lead">{{ $message }}</p>
    </header>
@endsection
