# REPL

Every agent that calls `installReplApi(context)` (the sample agent, all generated projects, and `FridaKit.start()` in simple mode) installs one global namespace for Frida's prompt. Helpers install no hooks until you call them; everything they install is detached by `$fk.unhookAll()` or agent teardown.

The preferred name is `$fk`. If another script already owns it, the kit falls back to `$fridaKit`, `$cinnaFridaKit`, then `__cinnaFridaKitRepl` (with a numeric suffix if needed), never overwriting an existing global. The startup log prints the chosen name; `$fk.globalName` returns it.

## Help and state

```js
$fk.help()               // all groups, colored (follows the logger's color option)
$fk.help("jni")          // filter by a word: native, jni, file, ios, ...
$fk.state()              // all agent state
$fk.state("analysisNativeModules")
```

## Tab-completion trees

Frida completes `<expr>.<Tab>` from `Object.getOwnPropertyNames(<expr>)`. `$fk.mods`, `$fk.classes` and `$fk.objc` are lazy trees built for that.

```js
$fk.mods.<Tab>                       // loaded modules: "libc.so" -> libc_so, "libfoo-jni.so" -> libfoo_jni_so
$fk.mods.libc_so.<Tab>               // exported functions
$fk.mods.libc_so.open                // { module, name, address, hook, trace }
$fk.mods.libc_so.open.trace(2)       // first 2 args + return value
$fk.mods.libtarget_so.encrypt.trace({ argCount: 4, backtrace: true, maxPerSecond: 50, hex: { arg: 0, length: 64 } })
$fk.mods.libc_so.open.hook({ onEnter(args) { console.log(args[0].readCString()); } })

$fk.classes.<Tab>                    // top-level packages of loaded Java classes
$fk.classes.java.io.File.<Tab>       // declared methods, $init (constructors), $use
$fk.classes.java.io.File.exists.overloads
$fk.classes.java.io.File.exists.trace({ backtrace: true })
$fk.classes.java.io.File.exists.hook(function () { return true; })
$fk.classes.java.io.File.$use        // Java.use("java.io.File")

$fk.objc.NSFileManager.<Tab>         // own methods and $class
$fk.objc.NSFileManager.fileExistsAtPath_.trace({ backtrace: true, describe: true })
$fk.objc.NSFileManager.$class        // ObjC.classes.NSFileManager

$fk.unhookAll()                      // detach every REPL hook; returns the count
```

Notes:

- Objective-C selectors: `- foo:bar:` → `foo_bar_`, `+ foo` → `$foo`.
- The Java class list is cached for 10 s; classes loaded later appear on the next refresh.
- When two names sanitize to the same key, only the first is listed; use the direct APIs below for the other.
- Java traces format strings, `byte[]` (hex + UTF-8 preview), arrays, `Map` and `List`. Calls above `maxPerSecond` (default 50) are dropped and summarised in one warning.
- The agent points the REPL's `Java` and `ObjC` globals at the kit's bridge instances.

## Groups

| Group | Functions |
|-------|-----------|
| `$fk.native` | `modules(scope?, options?)`, `functions(moduleName, name?, sources?)`, `search(name, options?)`, `hook(address, callbacks)`, `detachAll()` |
| `$fk.java` | `instances(className, max?)` (Java.choose, stops at max), `fields(obj)` (declared fields up to `java.lang.Object`) |
| `$fk.ios` | `info()`, `classes(name?, scope?)`, `methods(className, name?, inherited?)`, `hook(className, method, callbacks)`, `trace(className, method \| RegExp, options?)`, `instances(className, max?)` |
| `$fk.jni` | `exports(moduleName)` (static `Java_*`, `JNI_OnLoad`), `watch(options?)` (RegisterNatives monitor), `registrations()`, `stop()` |
| `$fk.fileIo` | `start(config?)`, `status()`, `stop()` (file-I/O monitor, see [Modules](Modules.md)) |
| `$fk.mem` | `dump(address, length?)` (safe hexdump), `str(address, max?)` (safe UTF-8 read) |

```js
$fk.native.modules("all")
$fk.native.functions("libtarget.so", /encrypt|decrypt/i)
$fk.native.search("SSL_read")                     // app modules by default
$fk.jni.watch({ includeBacktrace: true })
$fk.jni.registrations()
$fk.fileIo.start({ includePaths: ["/data/user/0/com.example/"] })
$fk.ios.classes(/session/i)                        // app-owned classes by default
$fk.ios.trace("NSURLSession", /^- dataTask/, { maxPerSecond: 20 })
const t = $fk.java.instances("com.example.Target", 20)[0]; $fk.java.fields(t)
$fk.mem.dump("0x1234", 128)
$fk.mem.str("0x1234", 64)
```

Objective-C trace options: `{ backtrace?, maxPerSecond?, describe? }`; `describe` (calls `-description` on arguments) defaults to `true`.

## Quick commands

Lines starting with `.` are frida-tools quick commands: split like a shell line, no quotes or parentheses. Registered only when the agent runs inside the frida-tools REPL.

```text
.fk [topic]                          help plus this list
.mods [filter]                       module names
.exports <module> [filter]           "name address" of exported functions
.trace <module> <export> [argCount]  .trace libc.so open 2
.dump <address> [length]             hexdump, default 128 bytes
.classes <filter>                    loaded Java classes, or ObjC classes on iOS (max 500)
.jtrace <class> <method>             .jtrace java.io.File exists
.otrace <class> <method>             .otrace NSFileManager -fileExistsAtPath:
.unhook                              same as $fk.unhookAll()
```

Frida's own `%autoperform on` wraps each typed expression in `Java.performNow`, so `Java.use(...)` works at the prompt without `Java.perform`.

## fk-repl

`bin/fk-repl.py` is the `frida` CLI with an extended completer (targets frida-tools 14.x; warns on other versions). It adds:

- quick-command names with descriptions after `.`;
- arguments of `.trace <module> <export>`, `.exports <module>`, `.jtrace <class> <method>`;
- names inside strings: `Java.use("`, `Process.getModuleByName("`, `$fk.native.functions("`, `$fk.jni.exports("`, `Module.load("`;
- `$fk.*` keys with their kind (`function (2 args)`, `object`).

```powershell
npm run build:agent:debug
npm run repl -- -U -f <package.name> -l dist/agent.debug.js
python bin/fk-repl.py --self-check     # device-free check against a local PING.EXE (Windows)
```

Each lookup has a 1 s timeout and returns nothing on error, so the prompt never blocks.

## Using it in your own agent

```ts
import { installReplApi, runAgent } from "@nquangit/f-kit";

const context = runAgent({ name: "my-agent" }, [/* modules */]);
installReplApi(context);
```
