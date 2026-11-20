V147 PROFILE AUTO-CONNECT FIX
- MV3 HTTP profile TTL increased from 15s to 90s (Chrome alarm heartbeat is ~30s).
- Heartbeat alarm now also reconnects WebSocket, not only HTTP polling.
- Chrome startup / Extension install wakes both WebSocket + HTTP registration.
- Legacy "Chrome profile (...)" display names migrate automatically to রায়হান ১, রায়হান ২, ...
- /প্রোফাইল shows the readable profile name without UUID noise.
- Existing persistent user -> profile UUID bindings remain unchanged.
- Extension version 3.7.91.
