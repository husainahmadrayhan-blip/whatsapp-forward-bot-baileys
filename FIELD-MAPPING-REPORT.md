# FIELD-MAPPING-REPORT.md — Supplied test data → parser JSON → BDRIS fields

Sources of truth used: the Bot-side parser `text_to_json.js` (the converter the API-ONLY pipeline actually runs), the Extension `content.js` DOM ids (verified identifiers the Extension fills in the real BDRIS form), the existing JSON template `createTemplate()`, and `geo_data.js`.

## Verified BDRIS identifiers (from Extension content.js)
- Parent blocks: `fatherNationality/fatherNameBn/fatherNameEn/fatherBrn/fatherBirthDate/fatherGender`, same for `mother*`
- Address geo cascade prefixes: `birthPlace*`, `permAddr*`, `prsntAddr*` with suffixes `Country, Div, Dist, CityCorpCantOrUpazila, PaurasavaOrUnion, WardInCityCorp, WardInPaurasavaOrUnion, Area, LocationId, GeolocationId`

## Mapping table for the supplied information

| Supplied field | Parser JSON path | BDRIS target (verified id) | Result |
|---|---|---|---|
| বাংলা নাম (child) | `person.firstNameBn` | child Bangla name field | ✅ mapped (`তানজিলা আক্তার`) |
| English Name (child) | `person.firstNameEn` | child English name field | ✅ mapped (`TANJILA AKTER`) |
| সন্তানের ক্রম: ১ | `person.childOrder` | child order dropdown | ✅ mapped, documented normalization `১ → "01"` |
| Gender: নারী | `person.gender` | gender dropdown | ✅ mapped, documented transformation `নারী → "FEMALE"` (BDRIS dropdown codes MALE/FEMALE/OTHER) |
| Date of Birth: 29/07/2008 | `person.birthDate` | date of birth | ✅ mapped `29/07/2008` (dd/mm/yyyy) |
| NID (child): blank | `person.nid` → absent, kept in `extra` | child NID | ⚪ missingFromData — optional for birth registration, never invented |
| Division ঢাকা | `*.division` | `*Div` | ✅ mapped |
| District মাদারীপুর | `*.district` | `*Dist` | ✅ mapped, geoId **31** |
| Upazila শিবচর | `*.upazila` | `*CityCorpCantOrUpazila` | ✅ mapped, geoId **374** |
| Union শিরুয়াইল | `*.union` | `*PaurasavaOrUnion` | ✅ mapped, geoId **2003475** |
| Ward ০৬ | `*.ward` | `*WardInCityCorp` / `*WardInPaurasavaOrUnion` | ⚠️ mapped as value `06`; **ward ID not verifiable offline** (geo_data ward lists are empty) |
| Post Office হাট শিরুয়াইল | `*.postOfficeBn` | PostOfc | ✅ mapped |
| Post Office English HAT SHIRUAIL | `*.postOfficeEn` | PostOfcEn | ✅ mapped |
| Village পশ্চিম কাকৈর | `*.villageBn` | village field | ✅ mapped |
| Village English Paschim Kakoir | `*.villageEn` | village English field | ✅ mapped |
| House: blank | `*.houseRoadBn/En` | house/holding | ⚪ missingFromData — optional, never invented |
| Father বাংলা নাম | `father.nameBn` | `fatherNameBn` | ✅ mapped (`মো: ইব্রাহীম সিপাই`) |
| Father English Name | `father.nameEn` | `fatherNameEn` | ✅ mapped (`MD EBRAHIM SAPHI`) |
| Father ID Number 5536081127 | `father.nid` | `fatherNid` | ✅ mapped (ID Number → NID, section-aware) |
| Father Birth Registration Number: blank | `father.brn` | `fatherBrn` | ⚪ missingFromData — optional when NID supplied |
| Father Date of Birth: blank | `father.birthDate` | `fatherBirthDate` | ⚪ missingFromData — optional when NID supplied |
| Father Nationality বাংলাদেশ | `father.nationality` | `fatherNationality` | ✅ mapped `1` (Bangladesh; template-verified) |
| Mother বাংলা নাম / English / ID 2386101105 / Nationality | `mother.*` | `mother*` | ✅ mapped (same rules as father) |
| Mother BRN / DOB blank | `mother.brn/birthDate` | `motherBrn/motherBirthDate` | ⚪ missingFromData |
| Mobile 01797546040 | `mobile` | OTP contact + submit mobile | ✅ mapped |

## Parser fixes implemented in this pass
1. Section headers `Child Information` / `Father Information` / `Mother Information` / `Birthplace and Address` / `Contact` are now recognized (previously everything landed in the child block — the mother's name was being parsed as the child's name).
2. Blank markers (`Not provided`, `নেই`, `N/A`, …) are stripped; blank fields stay blank and are reported, never invented.
3. `Nationality` (bare label) resolves to father/mother nationality by section; `বাংলাদেশ → 1`.
4. `ID Number` (bare label) resolves to father/mother NID by section.
5. `Post Office English`, `Village English`, `Ward` (Bangla digits), `সন্তানের ক্রম` (Bangla digit → `01`) mapped/normalized.
6. Gender normalized to BDRIS dropdown codes (`নারী → FEMALE`), documented transformation.
7. **Fabrication removed:** the old `completeGeoAddress` silently invented `ward=04`, `village=মানিকা`, `postOffice=চন্দনগর` when missing — this is deleted; blanks now surface in the validation report.
8. Geo IDs (`districtId/upazilaId/unionId`) are now resolved from `geo_data.js` by exact normalized name match and attached to each address as `geo:{...}`; unmatched names are flagged (`unmatched`) and **never guessed**.

## Address-section semantics (requires confirmation)
The supplied section is "Birthplace and Address" (one combined address). The parser applies it to `birthPlace`, `permanentAddress` and `presentAddress` identically — this mirrors the existing Extension behaviour (`copyBirthPlaceToPermAddr` / `copyPermAddrToPrsntAddr`) but the correct per-group split must be confirmed by the user/officer on the live form if it ever differs.
