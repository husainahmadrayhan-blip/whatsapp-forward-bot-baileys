# V159 Ward Cascade Fix
- Based on V158 combined build.
- `/api/geo/tree` returns only Upazilas that have a Union with a valid child Ward.
- Union dropdown receives only Unions with at least one valid child Ward.
- `wardNumber` is used when present; if null/missing, Ward number is extracted from names such as `ওয়ার্ড - 1` / `Ward - 1`.
- Changing Upazila selects the first valid child Union and its first valid Ward.
- Changing Union selects that Union's first valid Ward.
- The compiled Public Review UI no longer offers the blank `ওয়ার্ড ডেটা নেই` option in a valid GEO cascade.
- V158 accounting, Format archive, DOB return, reaction handoff and failed-image snapshot logic are unchanged.
