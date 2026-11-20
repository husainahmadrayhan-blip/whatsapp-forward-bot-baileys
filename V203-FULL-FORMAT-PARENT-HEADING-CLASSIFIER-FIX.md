# V203 Full Format Parent Heading Classifier Fix

Fixed a classifier regression where common complete formats using `পিতা:` / `মাতা:` and an unlabeled DOB line were classified as `ADDRESS_ONLY`.

Changes:
- `পিতা:` and `মাতা:` are now strong identity signals.
- `Father:` / `Mother:` are accepted in addition to `Father Name` / `Mother Name`.
- A standalone DD/MM/YYYY (and equivalent numeric date layout) is an identity signal.
- Complete person + parent + address formats now enter the FULL_FORMAT/Gemini extraction path instead of the legacy two-line address path.
- Legacy two-line BN+EN address behavior is unchanged and still generates directly without reaction.
