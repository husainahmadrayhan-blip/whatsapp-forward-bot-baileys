V144 Persistent Multi-Profile Binding
- Every running Extension profile auto-registers via persistent UUID (WebSocket + HTTP heartbeat).
- Automatic visible names: রায়হান ১, রায়হান ২, ...
- /প্রোফাইল lists live profiles.
- /প্রোফাইল 1 selects and persists a profile for that WhatsApp user.
- /প্রোফাইল 1 CustomName selects and renames it.
- Selected user's applications are routed ONLY to that profile.
- If selected profile is offline/busy, Bot waits/reports it; it does not silently use another profile.
- user/profile UUID/name bindings persist in bot-state.json across Bot restarts.
- Extension persistent profileId remains in chrome.storage.local and auto-reconnects after Bot restart.
