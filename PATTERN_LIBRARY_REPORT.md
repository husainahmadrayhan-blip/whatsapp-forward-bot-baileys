# Server-side Message Pattern Library

Generated from the supplied WhatsApp history/export files plus the existing 100 Application + 100 Format regression corpus.

## Stored pattern counts
- Application examples: 196
- Birth-registration Format examples: 70
- Existing regression corpus: 200 cases included in the library source set

## Runtime classification
- `application`: Application Number / application-style text
- `format`: birth-registration format text
- `document`: supported Image/PDF media
- `unsupported_media`: other media types
- `ordinary_text`: normal non-application/non-format text

## Storage
`data/message_pattern_library.json`

The classifier reads the library at startup/runtime. Override the location with:
`MESSAGE_PATTERN_LIBRARY_FILE=<path>`

The library is a data file. Additional examples can be added there without changing the core message-flow code. Existing structural rules remain authoritative for safety and compatibility.
