# V187 Public Review localhost.run URL fix

- Ignores `https://admin.localhost.run` and other service/documentation URLs.
- Does not treat the connection ID as a public Review URL.
- Accepts only the unique `https://<id>.lhr.life` URL from the `tunneled with tls termination` line.
- Uses a rolling line buffer so split SSH stdout/stderr chunks cannot corrupt URL detection.
- `FALLBACK HTTPS ready` and `pre-warmed and ready` now receive the actual public tunnel URL.
- V186 Gemini-primary `/make` fixes are preserved.
