V178 PARSER OWNERSHIP FIX

Root cause fixed:
- React client expected V177 but server.py still reported v67-unlabeled-names-20261001.
- Bot probe also accepted only /^v67-/, so a newly spawned parser could be misclassified/reused incorrectly.

V178:
- server.py + React client use the same version: v178-parser-owner-20261007
- Bot accepts/reuses only that exact embedded parser version.
- A stale v67/V177 localhost parser is ignored; a new free port is started automatically.
- Ward/Public Review fixes from V177 are preserved.
