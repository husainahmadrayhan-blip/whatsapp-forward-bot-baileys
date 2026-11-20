# V20: Old rules preserved + new additions

- Existing customer work-submission/document-count rules are unchanged. `MAX_DOCUMENTS` remains 6 because that is part of the previous system flow.
- The new Office delivery `DONE_DOCUMENT` counter is separate and does not mark the application case DONE.
- Application `DONE_APPLICATION` remains controlled by the existing application document-completion rule.
- Existing Office DOB matching, Dashboard DOB correction/retry, Format confirmation Poll, and Notice Poll remain enabled.
- No existing Office/Zone routing rule was replaced by the new DONE tracking.

Important: when installing, preserve the existing runtime `data/`, WhatsApp auth/session, and live databases.
