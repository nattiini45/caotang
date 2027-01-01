---
section: Fixed
---

- On Android a compile the app cannot save is reported as a failure beside Compile instead of being announced as exported (#1195).
- A file staged in chunks is checked chunk by chunk against the app's own count, so a file that lost a chunk under storage pressure is refused instead of saved, and a save the app cannot confirm says an incomplete file may be left instead of promising an empty place (#1195).
- A generated file name the platform's picker would refuse is fitted to the picker's rule before it is sent, so a long project name keeps its extension and a project whose name starts with a dot can still save its timeline picture (#1195).
- Capacitor's plugin-call log is off in every build, and a release build whose generated configuration opens the WebView to an inspector or leaves that log on fails instead of shipping it (#1195).
- A file the Android picker accepted is written even when the platform destroys the app behind the picker, for a small file as well as a large one, and a save whose picker never came back no longer blocks the next save for a day (#1195).
- A staged file another call is still writing can no longer be removed, so an open save cannot lose its bytes (#1195).
- When a bundle could not be made or saved, the notice still says which unused pictures were removed (#1195).
- A sealed value is removed from the phone's secure store only when the value or its key is confirmed gone; when neither can be confirmed the app says so instead of reporting a deletion (#1195).
- An export the picker accepted moves its bytes to a copy of its own before the write starts, so an activity the platform recreates cannot replace them or remove them under the write (#1195).
- The newest share copies survive a restart, so a share sheet's read grant still resolves when the receiving app opens it late (#1195).
- A save the app was still setting up when the platform destroyed its activity no longer takes the place of the next save or removes its files, and a save whose picker never opened no longer waits in the cache (#1195).
