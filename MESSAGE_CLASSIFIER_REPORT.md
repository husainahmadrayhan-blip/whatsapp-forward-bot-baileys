# Message Classifier Revision

The server-side classifier uses the message pattern library to distinguish:

- Application text: 9-digit application number plus application context such as name/DOB.
- Document: only an actual WhatsApp image/PDF media payload. A text filename such as `certificate.pdf` is not treated as a document.
- Format: structured birth-registration data with multiple strong fields and no application number.
- Ordinary text: everything else.

Current library: 291 application examples, 182 format examples.

Safety behavior: classifier output never bypasses application acceptance, document-count, duplicate, or format-priority guards.

Classifier library: 291 application + 182 format examples
