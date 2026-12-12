# iOS Internals

How the two iOS modules work, so you can tell what a log line means and where a bypass can miss. Source: `src/ios/ssl-pinning-bypass.ts`, `src/ios/jailbreak-bypass.ts`.

Both modules:

- run setup in a `setTimeout(delayMs)` (default `0`); `stop()` before it fires cancels setup;
- go idle (state `status: "idle"`, log `Objective-C runtime not available; ... idle`) when `ObjC.available` is false, so the same agent is safe on Android;
- log each bypassed target at `info` the first time and at `debug` afterwards;
- detach every listener on teardown, then run cleanups (revert replacements, release retained objects).

State keys: `iosSslPinningBypass`, `iosJailbreakBypass` (`installedHooks` count).

## SSL-pinning bypass

Technique follows SSL Kill Switch 2/3 (BoringSSL custom verify + PSK identity) and objection's iOS pinning hooks.

### SecTrust (`secTrustHooks`)

- `SecTrustEvaluateWithError`: on return, releases any `CFError` written to the out-parameter (`CFRelease`), writes `NULL` back, returns `true`.
- `SecTrustEvaluate`, `SecTrustGetTrustResult`: write `kSecTrustResultProceed` (1) to the result out-parameter and return `errSecSuccess` (0).

### BoringSSL (`boringSslHooks`)

Targets the system `libboringssl.dylib` (the stack under `NSURLSession` / Network.framework).

- If the library is not loaded when setup runs, the group is skipped with `libboringssl.dylib not loaded yet; BoringSSL hooks skipped (spawn the app to cover it)`.
- `SSL_CTX_set_custom_verify` / `SSL_set_custom_verify`: the `mode` argument is forced to `SSL_VERIFY_NONE`. Only the mode is changed; the system's callback stays, and with `SSL_VERIFY_NONE` BoringSSL turns its `ssl_verify_invalid` into `ssl_verify_ok`. No pointer into the script outlives unload.
- `SSL_get_psk_identity`: when it returns `NULL`, it returns a dummy identity instead. The system verify callback trusts PSK sessions, so a non-NULL identity makes it return `ssl_verify_ok`.
- Only SSL contexts created after the hooks are installed are affected: use spawn.

### Delegate challenges (`delegateHooks`)

At setup the module lists app-owned Objective-C classes (`listObjCClasses({ scope: "app", appPaths })`) and hooks those that implement, as their own methods:

- `- URLSession:didReceiveChallenge:completionHandler:`
- `- URLSession:task:didReceiveChallenge:completionHandler:`
- `- webView:didReceiveAuthenticationChallenge:completionHandler:`

On entry, if the challenge's authentication method is `NSURLAuthenticationMethodServerTrust` and it has a `serverTrust`:

1. The completion handler block is **not replaced**. The module reads the block's invoke function pointer (`Block_layout`: `isa`, `flags`, `reserved`, then `invoke`), and attaches an `Interceptor` hook to that invoke function once per distinct function. `Interceptor.flush()` commits it immediately because the delegate may call the handler synchronously.
2. It creates `[NSURLCredential credentialForTrust:serverTrust]`, retains it and records it against that handler pointer.
3. When the app calls the handler, the invoke hook sees the recorded block and rewrites the arguments to `NSURLSessionAuthChallengeUseCredential` (0) and the credential, then releases it on return.

Consequences:

- The app's own delegate code still runs; only the disposition and credential it passes are changed.
- A handler that the app copies to a new address (stack block copied to heap) is not matched and keeps the app's own disposition.
- After unload the invoke hook is gone, so a handler called later simply runs with the app's disposition. Credentials recorded for handlers never called are released on teardown.
- Classes loaded after setup are not scanned.

### Libraries (`libraryHooks`)

Installed only if the class is loaded at setup:

- AFNetworking `AFSecurityPolicy`: `- evaluateServerTrust:forDomain:` returns `YES`; `- setSSLPinningMode:`, `+ policyWithPinningMode:`, `+ policyWithPinningMode:withPinnedCertificates:` get `AFSSLPinningModeNone`; `- setAllowInvalidCertificates:` gets `YES`.
- TrustKit `TSKPinningValidator`: `- evaluateTrust:forHostname:` returns `TSKTrustDecisionShouldAllowConnection` (0).

## Jailbreak bypass

### Path canonicalization

All path checks go through `canonicalIosPath()` (exported), used by `createPathMatcher()`:

- lower-cases (the data volume is case-insensitive);
- collapses `//`, resolves `.` and `..`;
- maps the `/var`, `/tmp`, `/etc` symlinks to `/private/var`, `/private/tmp`, `/private/etc`.

So `/var/jb`, `/private/var/jb`, `/VAR/./jb` all match the same entry, and each configured path also hides everything below it.

```ts
import { createPathMatcher, canonicalIosPath } from "@nquangit/f-kit/ios";

const hidden = createPathMatcher(["/Applications/Cydia.app", "/private/var/stash"]);
hidden("/applications/./cydia.app/Info.plist"); // true
hidden("/var/stash");                           // true
canonicalIosPath("/var//mobile/../jb");         // "/private/var/jb"
```

### Native hooks (`nativeHooks`, `hotNativeHooks`)

- `access`, `stat`, `lstat`, `fopen`, `opendir` (plus `open` with `hotNativeHooks`): if the path argument is hidden, it is replaced by a path that neither exists nor can be created (`/.cinna-frida-missing/missing`), so the real call fails naturally with the right errno.
- `getenv`: returns `NULL` for names in `environmentVariables` (default `DYLD_INSERT_LIBRARIES`, `_MSSafeMode`, `_SafeMode`, `_SubstituteSafeMode`).

### Sandbox-write probe (`objcHooks`)

`- writeToFile:atomically:encoding:error:` and `- writeToFile:atomically:` on `NSString` are redirected to the missing path when `isSandboxEscapePath()` is true: an absolute path outside every app container (`.../Containers/Bundle/`, `.../Containers/Data/`, `.../Containers/Shared/`). Relative paths and `/dev/...` pass through. A probe like writing `/private/jailbreak.txt` therefore fails as it would on a stock device.

### Other Objective-C checks (`objcHooks`)

- `NSFileManager` `- fileExistsAtPath:`, `- fileExistsAtPath:isDirectory:`, `- isReadableFileAtPath:`: hidden paths are swapped for the missing path.
- `UIApplication - canOpenURL:`: returns `NO` when the URL scheme is in `urlSchemes` (default `cydia`, `sileo`, `zbra`, `zebra`, `filza`, `undecimus`, `activator`, `installer`, `dopamine`, `palera1n`).

### dyld image names (`dyldHooks`)

`_dyld_get_image_name` results containing any `imagePatterns` substring (substrate, libhooker, ellekit, frida, ...) are replaced with `/usr/lib/libSystem.B.dylib`. The replacement pointer is dyld's own copy of that name when found, so callers that cache the pointer never hold memory owned by the script after unload.

### fork (`forkHook`)

`fork()` is replaced (`Interceptor.replace`) with a function returning `-1`, as inside the iOS sandbox. Reverted on teardown.

## Known limitations

- **Unverified on a real device.** The iOS modules pass host-side typecheck, builds and the smoke test (which has no Objective-C runtime and only proves they idle cleanly). They have not yet been run on a physical iOS device.
- **Spawn.** Prefer `frida -U -f <bundle.id> -l dist/agent.js`. BoringSSL hooks affect only SSL contexts created after installation and are skipped if `libboringssl.dylib` is not loaded yet.
- **Late-loaded classes.** Delegate challenge hooks scan app classes once at setup; library hooks need `AFSecurityPolicy` / `TSKPinningValidator` loaded at setup.
- **Flutter TLS on iOS.** Flutter/Burp only redirects IPv4 sockets. Flutter's BoringSSL is statically linked into `Flutter.framework`, so its certificate check is not bypassed.
- **Anti-debug not covered.** No `sysctl` or `ptrace` hooks.
- **ObjC tracing.** `-description` is called on traced arguments by default (`describe: false` turns it off); an `NSException` raised by some object's `-description` would abort the target. Floating-point arguments, arguments after a by-value struct, and arguments beyond the eighth integer register are reported as unknown.
