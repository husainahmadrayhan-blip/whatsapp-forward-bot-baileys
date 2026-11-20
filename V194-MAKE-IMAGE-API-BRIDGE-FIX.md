# V194 Make office image bridge

Root cause: integrated Bot calls GET /api/bot/pdf-image-match while bundled Make-Server had only /api/pdf-images endpoints. This returned HTTP 404.

Added GET /api/bot/pdf-image-match to existing Make-Server/index.js. It matches the verified registrar office against uploaded images, supports zone aliases and avoids obvious wrong-city matches. Returns JSON with matched/image metadata. Does not modify PDF, CAPTCHA, Gemini, name cleaning or WhatsApp flow.

Important: library images must have uploaded files in Make-Server/data/pdf-images; an empty/default image entry cannot match. Position Server HTML-as-JSON error is separate and its originating endpoint was not identified in these source files; not claimed fixed.
