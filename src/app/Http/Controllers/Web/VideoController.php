<?php

namespace App\Http\Controllers\Web;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Inertia\Inertia;
use Inertia\Response;

class VideoController extends Controller
{
    public function websocket(Request $request): Response
    {
        return Inertia::render('Web/VideoWebsocket', [
            'initialRoom' => $request->query('room'),
        ]);
    }
}
