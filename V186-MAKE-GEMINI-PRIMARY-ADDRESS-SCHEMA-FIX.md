# V186 /make Gemini Primary Address Fix

- Full Format address extraction remains Gemini-primary; no local parser fallback.
- Prompt requires exact `addressBn` / `addressEn` schema.
- Parser accepts safe Gemini key variants (`bn/en`, `address_bn/address_en`) so valid responses are not silently discarded.
- Logs parsed Gemini JSON and exact address rejection reason.
- Raw Full Format can never fall through to the legacy address parser.
- Existing two-line address flow is unchanged.
