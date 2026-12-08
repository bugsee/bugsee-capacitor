# Validation checklist

Run on a real device or emulator with a real token entered at run time. Record the date, platform, OS version and SDK versions with each pass. Nothing here has been run yet.

| # | Screen | Action | Expected |
|---|---|---|---|
| 1 | Setup | Open the app with no token | "No token yet", status "not launched" |
| 2 | Setup | Paste a malformed value, Save | "Not a Bugsee app token"; nothing stored |
| 3 | Setup | Scan the dashboard QR | "Token saved on this device."; last four characters shown |
| 4 | Setup | Scan a QR of anything else | "Not a Bugsee app token" |
| 5 | Setup | Deny the camera permission | Falls back to paste with a message |
| 6 | Setup | Launch Bugsee | Status becomes "launched"; the session appears in the dashboard |
| 7 | Setup | Stop | Status "not launched" |
| 8 | Setup | Launch automatically, restart the app | Launches without a tap |
| 9 | Setup | Forget token | Token and auto-launch cleared |
| 10 | Android only | Launch, then watch the screen | Not blacked out after launch (the startup hold is released) |
