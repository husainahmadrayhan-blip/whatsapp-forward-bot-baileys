# V278: Persistent six-tab Nextsoft verification pool

- At Make Server startup, previously saved credentials trigger auto-login. After successful authentication the server preopens six tabs in the SAME isolated Chrome profile and warms each on the authenticated birth registration page.
- A `/make` verification **does not open a new tab or log in**: it is dispatched to an idle persistent tab. Six requests run concurrently; further requests wait in a FIFO queue (max 120 pending). A batch of 60 is processed in waves, not all at once.
- One browser session is shared by the six tabs; they are **not six independent login sessions**. If the provider revokes the session, all tabs may be affected.
- Login/105-minute refresh has exclusive scheduling: it waits for active verifications, and incoming verifications wait until refresh finishes. After login, six tabs are warmed again.
- On a worker failure the affected tab is closed and recreated on its next request; no request reuses another worker's page.
- Status: GET http://127.0.0.1:3000/api/nextsoft/status reports readyTabs, workerReady, activeVerifies and queuedRequests.
- If Nextsoft is not ready or verification fails, the existing BDRIS fallback handles the request.
- Existing V277 address/registrar validation is retained.
- Credential/session secrets are NOT included in the ZIP. Never share live cookies.
- Only JS syntax and ZIP integrity can be tested here. No live provider or 60-image end-to-end test was performed. Back up your existing bot before trying this build.
