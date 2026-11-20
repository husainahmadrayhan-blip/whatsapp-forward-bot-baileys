# V290 — Direct office shortcut gate fix

Root cause: Main Router passed /৯/ and /৯/৩ to V153, but V153 handleV153Upsert rejected them in its early explicitV153Command authorization gate. The later shortcut handler was never reached for an idle session.

Fix: Recognize numeric office shortcuts and configured named office shortcuts at the inner gate, reusing the existing parser, registry and modifier handling. Existing /আবেদন commands remain unchanged.

Offline verification: syntax, parser examples, and ZIP CRC. Live WhatsApp sending not tested.
