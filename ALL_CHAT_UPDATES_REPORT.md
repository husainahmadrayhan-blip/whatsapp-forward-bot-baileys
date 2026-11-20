# All Chat Updates - Fix Report

Source baseline: `v333-entry-test-MAIN-BOT-OFFICE-ROUTING-FIXED.zip`

## Changes

1. **Main Bot Office Routing**
   - Preserved the Zone-01 and Zone-07 text-only routing fix.
   - Their Application information is sent immediately on acceptance; their Documents are not forwarded.
   - Other offices retain the previous Document-triggered workflow.
   - Customer acceptance/progress messages were shortened.

2. **AI API fallback**
   - The Bot tries the configured AI provider(s) through the existing gateway.
   - If configured API calls fail or time out, the Bot reports `API নেই • Local Rules` and calls the parser's built-in local rules route.
   - If Local Rules also fails, the Bot reports the failure instead of fabricating JSON.

3. **API/BDRIS response timeouts**
   - AI provider response windows increased to 90 seconds for Gemini/FreeLLMAPI and 60 seconds for other providers.
   - Local Rules fallback gets up to 120 seconds.
   - BDRIS OTP submission wait increased to 90 seconds; Bot-side Extension request timeout increased to 120 seconds.

4. **Chrome tab performance**
   - Removed broad `browser.pages()` scans from the V153 application path.
   - Uses the pinned target ID first and scans only BDRIS page targets when a fallback lookup is needed.
   - Extension tab queries are restricted to BDRIS tabs instead of every open Chrome tab.

5. **BDRIS OTP/Submit response**
   - The Extension returns the actual visible BDRIS response text after OTP Submit.
   - The Bot reports the response received from BDRIS, not a generic “submit successful” message.
   - Wrong OTP, expired OTP, duplicate information, multiple registrations for the same DOB, and other visible BDRIS alert responses are surfaced as errors.
   - Success is reported only when the existing BDRIS success/application-number detection confirms it.

6. **`/retry` recovery**
   - Retry is routed through the main Bot to V153.
   - Retryable failures retain the verified JSON and mark the session for retry.
   - Incoming Documents are cached before upload so the same files can be reused.
   - `/retry` cleans up the previous application tab, releases the previous profile lease, and starts a new BDRIS application using the saved verified JSON and cached Documents.
   - The retry flow does not reuse a failed OTP as a new OTP; it requests a fresh OTP at the appropriate stage.

7. **Short WhatsApp messages**
   - Format, Document, OTP, application status, and Office handoff messages were shortened with meaning-appropriate emoji.

8. **Stale test correction**
   - `auto_office_routing_test.js` expected six old source IDs while the active `config.js` defines four current sources. The test now asserts the four actual configured sources. No retired IDs were re-added to production routing.

## Files changed

- `index.js`
- `V153-Engine/src/index.js`
- `V153-Engine/src/react-application.js`
- `V153-Engine/AI-Extension/background.js`
- `V153-Engine/AI-Extension/content.js`
- `ai_provider_gateway.js`
- `auto_office_routing_test.js`
- `reliability-update-test.js`

## Checks

Passed:
- Node syntax checks for all changed JavaScript files
- Reliability update assertions
- Auto-office routing test
- Zone-01/Zone-07 document-block test
- V333 document and routing tests
- V336 V153 format mapping test
- AI provider gateway tests
- Admin and reaction repair tests
- Pattern library tests

Not verified live:
- A live WhatsApp conversation and real BDRIS OTP submission were not run from this environment.
- `final_integration_test.js` cannot run here because the ZIP runtime dependencies (including `dotenv`/Baileys) are not installed in this environment.
