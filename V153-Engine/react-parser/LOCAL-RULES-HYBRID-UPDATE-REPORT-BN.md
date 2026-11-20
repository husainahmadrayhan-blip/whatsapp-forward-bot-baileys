# Unified Local Rules Hybrid Assist - Update Report
Date: 2026-11-18

## Implemented
- Added local_rules_assist.py, called directly from the existing Local Rules fallback in server.py.
- Regex/custom extraction remains the baseline and its populated fields are preserved.
- RapidFuzz is used for conservative alias/label matching, only filling blank fields from source-visible values.
- Pydantic validation runs as a schema guard; unknown schema keys are retained.
- Existing local GLiNER2 enrichment is invoked by the helper only when name fields remain blank.
- ONNX Runtime installed and capability checked, but no compatible ONNX GLiNER model is configured, so ONNX inference is not yet active.
- Updated requirements to include Pydantic, RapidFuzz, ONNX Runtime, and GLiNER2.

## Files changed
- server.py
- requirements.txt
- New: local_rules_assist.py
- New: test_local_rules_assist.py

## Tests
- Python syntax compile for helper, server, baseline rules and test: PASS.
- Hybrid helper smoke test: PASS.
- Verified existing applicant names are preserved and never overwritten.
- Verified Bengali father/mother name labels fill the correct blank fields.
- RapidFuzz, Pydantic and ONNX Runtime package imports: PASS.

## Performance guard / caveats
- GLiNER2 model is cached locally.
- Cold inference/load test exceeded the short test window and showed approximately 2 GB working memory on the model process. The test was stopped to protect system resources.
- GLiNER2 therefore remains disabled by default; existing helper supports conditional missing-field enrichment if explicitly enabled.
- ONNX Runtime is installed but not executing inference until an appropriate ONNX model is available.
- Local HTTP API smoke test returned HTTP 400 with the synthetic test payload; it is not counted as passing. The parser's error response was not recovered during this session.

## Backups
- server.py.hybrid-backup-20261118-065710
- rules.py.hybrid-backup-20261118-065710

## Integration
The parser server on port 62529 was restarted with the updated code. No separate UI or parser was created; the helper is part of the existing Local Rules flow.
