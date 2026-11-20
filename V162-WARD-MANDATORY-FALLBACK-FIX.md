# V162 Ward Mandatory Fallback Fix

- Public Review GEO selection can no longer keep a Union with no valid Ward.
- When a source Union is missing, invalid, or has no Ward, another Union under the same Upazila that has a valid Ward is selected.
- When Ward is missing/invalid, the first valid Ward of the selected valid Union is selected.
- This also runs on initial GEO tree load, not only after manually changing Upazila/Union.
- District changes are reconciled after the new GEO tree loads.
- Dropdowns defensively hide Upazila/Union entries that cannot produce a valid Ward.
