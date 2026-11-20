# V303 Parser StopIteration fix

- Fixes `StopIteration` in `V153-Engine/react-parser/address_geo.py` when a district resolves through aliases but does not compare equal to the original standalone line.
- Uses a safe lookup for district, upazila and union; if no matching source line is found, does not invent an address.
- Keeps V302 Zone-10 routing, screenshot handling and other project code unchanged.
- Gemini 503 remains an upstream availability issue; rule fallback will no longer crash at this particular `next()` call.
- Tested with `py_compile` and representative district aliases. Not live-tested on WhatsApp or BDRIS.
