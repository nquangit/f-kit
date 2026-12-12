# f-kit Wiki

> This folder is the project wiki, kept as Markdown inside the repository because GitHub wikis are not available for this private repo. Pages follow wiki naming (`Page-Name.md`) and link to each other with relative `.md` links, so they read the same when browsing `docs/wiki/` on GitHub. Navigation: [_Sidebar](_Sidebar.md).

`@nquangit/f-kit` is a Frida 17+ TypeScript kit for Android and iOS. It ships:

- a reusable library (`src/` → `lib/`) with subpath exports `@nquangit/f-kit/core`, `/android`, `/ios`, `/flutter`, `/native` and `/analyze`;
- a sample agent (`agent/` → `dist/agent.js`);
- a project initializer (`frida-new-project`) that scaffolds simple JavaScript, structured TypeScript or combined projects;
- a REPL namespace (`$fk`) with tab completion for native modules, Java classes and Objective-C classes.

The detailed per-function reference is [docs/API_REFERENCE.md](../API_REFERENCE.md). These pages are task-oriented.

## Features

| Area | What you get |
|------|--------------|
| Agent runner | `runAgent(config, modules)`: one logger per module, module setup isolation, teardown on `unload()`, runtime parameters via `frida -P` |
| Android | SSL-pinning bypass, CA re-pinning, root bypass, JNI `RegisterNatives` monitor, `withJava` / `installJavaMethodHook` |
| iOS | SSL-pinning bypass (SecTrust, BoringSSL, delegate challenges, AFNetworking/TrustKit), jailbreak bypass, `withObjC` / `hookObjCMethod`, app and class inspection |
| Flutter | Redirect IPv4 `connect()` of selected hosts to Burp (Android and iOS) |
| Analysis | Spawn-safe passive analysis, observe-only detection hooks, file-I/O monitor |
| Native | Module/export lookup, `attachExport`, safe memory reads and hexdump |
| REPL | `$fk.help()`, `$fk.mods`, `$fk.classes`, `$fk.objc`, quick commands (`.trace`, `.jtrace`, `.otrace`, ...), `fk-repl` completer |

Android modules idle when no Java VM is present; iOS modules idle when the Objective-C runtime is missing. One agent can be loaded on either platform.

## Quick links

- [Installation](Installation.md)
- [Quick Start: Android](Quick-Start-Android.md)
- [Quick Start: iOS](Quick-Start-iOS.md)
- [Project Initializer](Project-Initializer.md)
- [REPL](REPL.md)
- [Modules](Modules.md)
- [iOS Internals](iOS-Internals.md)
- [Extending](Extending.md)
- [Releasing](Releasing.md)
- [Troubleshooting](Troubleshooting.md)

Other docs in the repo: [Implementation Guide](../IMPLEMENTATION_GUIDE.md), [Project Initializer reference](../PROJECT_INITIALIZER.md), [Extending Guide](../EXTENDING.md), [Publishing](../PUBLISHING.md).
