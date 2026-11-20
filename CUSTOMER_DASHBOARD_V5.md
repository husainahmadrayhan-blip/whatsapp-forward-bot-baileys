# Customer Dashboard v5

- Dashboard now shows two separate customer lists: Personal Customer and Group Customer.
- A dashboard customer is an identity that has submitted a Format or an accepted Application. Document-only identities are excluded from these customer lists.
- Application acceptance is counted once as APPLICATION_PERSONAL or APPLICATION_GROUP.
- Existing Personal/Group/Office counters remain separate.
- Customer cards show ID, zone, format count, application count and total work.
- Existing customer/rate configuration remains editable from the web panel.

Tests:
- node --check admin_server.js: PASS
- node --check index.js: PASS
- web_control_test.js: PASS
- identity_counting_regression_test.js: PASS
- New customer activity counter test: PASS
- group_personal_identity_test.js: existing fixture failed (5 != 2); not caused by this dashboard patch.
