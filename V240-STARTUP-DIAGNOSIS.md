# V240 safe startup and WhatsApp session diagnostics

Use RUN-ALL-WINDOWS-SAFE.bat instead of the original RUN-ALL-WINDOWS.bat to keep the main Node process in the foreground and preserve its exit code. This avoids an extra `start ... cmd /K` layer for the main Bot and makes startup errors visible. Make Server windows remain separate.

Do not run `node src\index.js` to test the main router: the project entrypoint is root `index.js`. Do not run multiple Bot processes against the same Baileys auth directory.

`Bad MAC` in libsignal means a WhatsApp encrypted message could not be decrypted with available session keys. It is not fixed by restarting React, editing the V153 router, or deleting auth. First confirm that there is exactly one Baileys process and watch whether new messages decrypt. If it persists, inspect the relevant auth/session and connection lifecycle with a backup, without exposing credentials in logs.

`AssignProcessToJobObject (87)` is a Windows child-process/job error; this launcher change does not guarantee it cannot recur in a nested subprocess. If it recurs, capture the lines before the error and identify the subprocess.

V239's V153 socket safety logic is preserved. This version does not claim to repair damaged cryptographic sessions or implement persistent retry queues.
