# V184 /make Full Format classifier fix
- Full Format is classified from applicant/parent identity signals + address signals.
- Address-only input continues to use the legacy two-line parser.
- FULL_FORMAT can never fall through to splitMakeAddresses().
- If Gemini extraction fails or returns no complete BN+EN pair, PDF generation stops and asks for retry/two-line address.
- Two extracted address pairs still use the existing 1/2 selection flow.
