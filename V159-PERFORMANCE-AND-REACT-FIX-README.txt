V159 / MAIN BOT + V153 React Parser diagnostics update

ARCHITECTURE
- The main bot's index.js owns the primary WhatsApp transport.
- V153 is embedded through the shared master Baileys socket; it should not start a second WhatsApp login when loaded by the main bot.
- The local React/Python parser is a helper HTTP service, not a second WhatsApp bot. Do not run V153-Engine/src/index.js as a separate bot process when the main bot already embeds it.

NEW DIAGNOSTICS
- [RUNTIME DIAG] every 30 seconds: process CPU %, event-loop p95/max delay, RAM RSS/heap/free RAM and system load.
- [REACT REQUEST] START / ACCEPT / AI_FAIL / RULES_FALLBACK: parser request duration, trace ID, method and identity field-presence flags. No API key is logged.
- Existing [AI GATEWAY] and [GEMINI DIAG] lines show provider/API wait time.

HOW TO READ IT
1) High [GEMINI DIAG] waitMs / AI GATEWAY ms, but low CPU and low eventLoopP95Ms: provider/network latency, not a slow computer.
2) High cpuPct plus high eventLoopP95Ms, especially with high RSS/low freeRam: computer/process load is a likely cause.
3) High eventLoop delay but low CPU: synchronous blocking work or another event-loop stall; compare timestamps and process activity.
4) AI GATEWAY OK followed by [REACT REQUEST] ACCEPT fields=.../7 with a false identity flag: AI/field mapping omitted a field. Check the same trace ID in parser logs, including acceptedFields/rejectedFields and method. Rules fallback means AI failed validation/provider and local rules was used.
5) If provider waits are high and machine metrics are normal, adding more bot processes will not fix the delay.

FIX INCLUDED
- Added safe timing/field-presence logs around requestParser; it does not log names, DOB, addresses, API keys, or full JSON.
- The AI response remains authoritative on successful provider response; local rules are not used to reject a successful response unless classificationOnly is explicitly requested. The existing server source-only blank-field merge remains intact.
- The main bot and embedded V153 continue to use the master WhatsApp socket; no second WhatsApp login is added.

TESTS
- Run from project root: node --check index.js
- Run: node --check V153-Engine/src/index.js
- Run: node --check V153-Engine/src/react-application.js
- Run: node --check runtime-diagnostics.js
- Run: python -m py_compile V153-Engine/react-parser/server.py
