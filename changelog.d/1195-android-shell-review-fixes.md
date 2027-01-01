---
section: Fixed
---

- On Android a compile the app cannot save is reported as a failure beside Compile instead of being announced as exported (#1195).
- A file staged in chunks is checked chunk by chunk against the app's own count, so a file that lost a chunk under storage pressure is refused instead of saved, and a save the app cannot confirm says an incomplete file may be left instead of promising an empty place (#1195).
- A generated file name the platform's picker would refuse is fitted to the picker's rule before it is sent, so a long project name keeps its extension and a project whose name starts with a dot can still save its timeline picture (#1195).
- Capacitor's plugin-call log is off in every build, and a release build whose generated configuration opens the WebView to an inspector or leaves that log on fails instead of shipping it (#1195).
- A file the Android picker accepted is written even when the platform destroys the app behind the picker, for a small file as well as a large one, and a save whose picker never came back no longer blocks the next save for a day (#1195).
- A staged file another call is still writing can no longer be removed, so an open save cannot lose its bytes (#1195).
- When a bundle save is cancelled or refused, the notice still says which unused pictures were removed (#1195).
