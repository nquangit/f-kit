# Troubleshooting

## "Java VM is not available" / "Objective-C runtime not available"

Expected on the other platform. The same agent loads on Android and iOS, and modules for the missing runtime idle instead of failing:

| Log line | Meaning |
|----------|---------|
| `Java VM is not available in this process` (warn, from `withJava`) | An Android module or helper ran in a process with no ART VM (iOS, native daemon, host process). Nothing was hooked |
| `Java VM not available; Android analysis skipped` | Passive analysis skipped the Android part |
| `Objective-C runtime not available; iOS SSL pinning bypass idle` | iOS module idle, state `status: "idle"` |
| `Objective-C runtime not available; iOS jailbreak bypass idle` | Same, jailbreak bypass |
| `Objective-C runtime is not available in this process` | An iOS helper (`withObjC`, `$fk.ios.*`) was called outside iOS |

If you see the Java message **on Android**, you are probably attached to a non-app process (check the `-f`/`-n` target), or the runtime/bridge versions do not match (next section).

## Version mismatch

Symptoms: script fails to load, `Java`/`ObjC` unexpectedly unavailable, crashes on attach, compiler errors from `frida-compile`.

```powershell
npm run doctor
```

Align the host `frida` CLI, the `frida` npm package (via `frida-compile`) and the device's `frida-server`/Gadget. `doctor` warns when the CLI and the npm package differ in major.minor; it cannot read the `frida-server` version, so check that on the device.

## Two TLS strategies enabled

`certRepinning and sslPinningBypass both replace SSLContext.init; enable only one TLS strategy` means both Android TLS modules are on. Keep one.

## Flutter Burp does not redirect

- **Platform.** It hooks `connect`/`getaddrinfo` from `libc.so` on Android and from global exports on iOS (`darwin`). It does not work in Windows or other host processes (no `libc.so`), so it cannot be exercised with the local smoke target.
- **IPv4 only.** `burpHost` must be an IPv4 literal. Only IPv4 `connect()` calls are rewritten; IPv6 connections are not. `getaddrinfo returned no IPv4 result` means the host resolved only to IPv6.
- **Host matching.** A target matches only when the app resolves that exact hostname through `getaddrinfo` after the hook is installed (spawn), and, if `port` is set, the original port matches.
- **Reaching Burp.** `burpHost` is dialed from the device. With `127.0.0.1` you need a reverse port forward (for example `adb reverse tcp:8080 tcp:8080` on Android); with a LAN IP, Burp must listen on that interface and the host firewall (Windows Defender Firewall included) must allow the port. Because the app is not proxy-aware, Burp's listener needs invisible proxying.
- **TLS.** Redirecting is not enough for Flutter on iOS: Flutter's statically linked BoringSSL still verifies certificates. On Android, combine with the Java SSL bypass only where the app uses Java TLS.

## iOS BoringSSL hooks skipped

`libboringssl.dylib not loaded yet; BoringSSL hooks skipped (spawn the app to cover it)`: you attached, or set up before the library loaded. Use spawn:

```powershell
frida -U -f <bundle.id> -l dist/agent.js
```

Even when installed, BoringSSL hooks only affect SSL contexts created afterwards. See [iOS Internals](iOS-Internals.md#known-limitations).

## Smoke test on Windows

`npm run smoke` compiles `scripts/smoke/agent.ts` with the `frida` npm package, spawns `C:\Windows\System32\PING.EXE -n 30 127.0.0.1` on the local device, runs the checks and kills the process. Prints `PASS`/`FAIL` per check.

- It needs `npm install` first (uses `node_modules/frida`), and the local Frida must be allowed to spawn and inject into `PING.EXE` (security software can block this).
- There is no Java or ObjC runtime in `PING.EXE`, so it only proves Android/iOS modules idle cleanly. Device behavior still needs a real run.
- If `node_modules` is a link (for example a junction), the script copies `src/`, the smoke agent and the bridge packages to a temp folder before compiling.
- On Linux CI the smoke step is non-blocking because hosted runners may restrict ptrace.

For a quick manual host check:

```powershell
npm run build:agent:debug
frida -f C:\Windows\System32\PING.EXE -q --kill-on-exit -l dist/agent.debug.js
```

## REPL

- `$fk` is undefined: the agent did not call `installReplApi(context)`, or another script owns `$fk`; check the startup log for the chosen name (`$fridaKit`, ...).
- Quick commands (`.trace`, ...) missing: they register only inside the frida-tools REPL, not when loaded by a host script.
- `fk-repl` warns about the frida-tools version: it targets frida-tools 14.x.
