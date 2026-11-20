# Format + Application Document Rules

- Format is NOT sent to FORMAT_GROUP_ID.
- Format text/media is sent to FORMAT_OFFICE_NUMBER only.
- After a Format is accepted, up to 6 documents may be received for 3 minutes.
- Documents arriving after the 3-minute Format window are ignored until a new Format/Application session starts.
- After an Application Number is accepted, up to 6 documents may be received for 3 minutes.
- Documents arriving after the Application 3-minute window are ignored and are not placed in the pre-application queue.
- Ordinary Age/age-related text is not forwarded to Office while an Application session is active.
- A new Application Number closes the previous active session.
- Application parsing accepts order-independent fields: Application Number, application nature, office/address, name, DOB may appear in different orders.
- Short English month dates such as `11 Mar 1983` are accepted.
- Office Group IDs remain distinct from Personal @lid IDs; Office Group source mapping is used only for Office routing.
