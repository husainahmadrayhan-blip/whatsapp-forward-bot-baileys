V148 Gmail / Guest profile fix
- Chrome signed-in profile email is reported automatically using chrome.identity when available.
- Fixed Gmail labels: husainahmadrayhan@gmail.com, mirajgpt57@gmail.com, rayhanttp817@gmail.com.
- Other profiles are named Guest 1, Guest 2, ... persistently.
- Extension HTTP + WebSocket registration includes profile identity and wakes/reconnects in background.
- /প্রোফাইল lists Gmail/Guest names and routes a selected user's applications only to that live/free profile.
- Existing UUID/user bindings persist across Bot restart.
IMPORTANT: Reload this V148 AI-Extension in every Chrome profile once so the new identity permissions are granted.
