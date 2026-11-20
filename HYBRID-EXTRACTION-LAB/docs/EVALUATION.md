# Evaluation guide

## Per-field scoring
প্রতিটি input-এর expected JSON হাতে তৈরি করুন। প্রতিটি field-এর জন্য:
- Exact match = 1
- Correct value but harmless normalization difference = 0.5
- Wrong / invented / wrong-person assignment = 0
- Correctly empty when source does not contain the field = 1

## Metrics
- Field precision = correct non-empty predictions / all non-empty predictions
- Field recall = correct non-empty predictions / all expected non-empty fields
- Hallucination count = predictions with no supporting source span
- Role error count = correct value assigned to wrong person/role
- Latency = wall-clock seconds
- Fallback rate = cloud calls / hybrid runs

## Test set
অন্তত 30-50টি আলাদা format variation দিয়ে manual gold JSON তৈরি করে তুলনা করুন। একই template-এর প্রায় একই text train/test হিসেবে ভাগ করবেন না। এই Lab এখন framework capability benchmark; এখানে training নেই।
