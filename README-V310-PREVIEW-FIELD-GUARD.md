# V310 — Original editable BDRIS form verification before Preview

- Based on V309; preserves prior project files.
- Stores each application's source JSON in extension session storage under its session key.
- Before FINALIZE_PREVIEW, checks actual editable BDRIS name inputs, repairs empty inputs using the same application JSON and existing `fillNameText` function.
- Never overwrites a nonempty conflicting name. Missing editable selectors or mismatches block Preview rather than fabricate a screenshot.
- This does NOT edit the server-rendered OTP Preview DOM, and cannot force BDRIS backend to persist values if its server drops them. Live BDRIS verification is required.
- Keep existing databases, settings and Chrome extension pairing when upgrading. Reload the unpacked Chrome extension after copying files.
