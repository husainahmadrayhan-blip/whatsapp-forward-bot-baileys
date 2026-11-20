# V316 — Alternative API selection (source update)

React parser now offers: Auto (Gemini → Groq → offline Rules), Gemini only, Groq only, and Rules only.
Groq API key must be saved in the React UI to use Groq; Groq is an existing provider in this codebase, not a newly invented endpoint. Gemini and Groq calls each have a 16-second browser deadline; fallback to Rules if no provider succeeds. No model output is accepted without existing server-side source checks.

IMPORTANT: The React `main.jsx` source was updated, but its compiled `dist` assets could not be built in the packaging environment (npm registry dependencies unavailable). On the target Windows machine, run `npm ci` and `npm run build` in `V153-Engine/react-parser` before starting the bot. This is a source update, not a ready-to-run verified build.

Do not delete the WhatsApp authentication/session folders. Back up user data before replacing a version.
