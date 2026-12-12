#!/usr/bin/env python3
"""Frida CLI with completions for @cinna/frida-kit."""

from __future__ import annotations

from contextlib import nullcontext
import importlib.metadata
import json
import os
from pathlib import Path
import queue
import re
import sys
import threading
import time
from typing import Any, Callable, Iterable

import frida
from frida_tools import repl as frida_repl
from frida_tools import repl_inspect
from prompt_toolkit.completion import CompleteEvent, Completion
from prompt_toolkit.document import Document


EVAL_TIMEOUT_SECONDS = 1.0
MAX_ITEMS = 200
MAX_JSON_CHARS = 1024 * 1024
# Generic key lists (globals, big modules) are filtered client-side, so they need a higher cap.
MAX_KEYS = 20000
CACHE_SECONDS = 2.0

QUICK_COMMANDS = {
    "fk": "show frida-kit REPL help",
    "mods": "list loaded native modules",
    "exports": "list exports from a module",
    "trace": "trace a native export",
    "dump": "hexdump memory at an address",
    "classes": "list loaded Java classes",
    "jtrace": "trace a Java method",
    "unhook": "remove hooks installed through $fk",
}

STRING_CALLS = {
    "Java.use": "classes",
    "$fk.native.functions": "modules",
    "$fk.jni.exports": "modules",
    "Process.getModuleByName": "modules",
    "Process.findModuleByName": "modules",
    "Module.load": "modules",
}


class FkCompleter(frida_repl.FridaCompleter):
    def __init__(self, repl: Any) -> None:
        super().__init__(repl)
        self._cache: dict[tuple[str, ...], tuple[float, list[Any]]] = {}

    def get_completions(
        self, document: Document, complete_event: CompleteEvent
    ) -> Iterable[Completion]:
        prefix = document.text_before_cursor

        quick = self._quick_completions(prefix)
        if quick is not None:
            yield from quick
            return

        string = self._string_completions(prefix)
        if string is not None:
            yield from string
            return

        fk_match = re.search(r"(\$fk(?:\.[A-Za-z_$][\w$]*)*)\.([\w$]*)$", prefix)
        if fk_match is not None:
            completions = self._fk_completions(fk_match.group(1), fk_match.group(2))
            if completions:
                yield from completions
                return

        yield from super().get_completions(document, complete_event)

    def _get_keys(self, code: str) -> list[str]:
        expression = code.rstrip().removesuffix(";")
        values = self._evaluate_json(
            f"(() => {{ const values = ({expression}); "
            f"return Array.isArray(values) ? values.slice(0, {MAX_KEYS}) : []; }})()"
        )
        if not isinstance(values, list):
            return []
        names = {value for value in values if isinstance(value, str) and self._is_valid_name(value)}
        return sorted(names)

    def _quick_completions(self, prefix: str) -> list[Completion] | None:
        if not prefix.startswith(".") or "\n" in prefix:
            return None

        body = prefix[1:]
        if not any(character.isspace() for character in body):
            return [
                Completion(name, -len(body), display_meta=description)
                for name, description in QUICK_COMMANDS.items()
                if self._pattern_matches(body, name)
            ]

        parts = body.split()
        if not parts or parts[0] not in QUICK_COMMANDS:
            return None

        command = parts[0]
        arguments = parts[1:]
        trailing_space = bool(body) and body[-1].isspace()
        argument_index = len(arguments) if trailing_space else max(0, len(arguments) - 1)
        partial = "" if trailing_space or not arguments else arguments[-1]

        if command == "trace" and argument_index == 0:
            return self._value_completions(self._modules(partial), partial, "loaded module")
        if command == "trace" and argument_index == 1 and arguments:
            return self._value_completions(
                self._exports(arguments[0], partial), partial, f"export from {arguments[0]}"
            )
        if command == "exports" and argument_index == 0:
            return self._value_completions(self._modules(partial), partial, "loaded module")
        if command == "exports" and argument_index == 1 and arguments:
            return self._value_completions(
                self._exports(arguments[0], partial), partial, f"export from {arguments[0]}"
            )
        if command == "jtrace" and argument_index == 0:
            return self._value_completions(self._classes(partial), partial, "loaded Java class")
        if command == "jtrace" and argument_index == 1 and arguments:
            return self._value_completions(
                self._methods(arguments[0], partial), partial, f"method on {arguments[0]}"
            )
        return []

    def _string_completions(self, prefix: str) -> list[Completion] | None:
        calls = "|".join(re.escape(call) for call in STRING_CALLS)
        match = re.search(rf"(?:{calls})\s*\(\s*(['\"])([^'\"]*)$", prefix)
        if match is None:
            return None

        call_match = re.search(rf"({calls})\s*\(\s*['\"][^'\"]*$", prefix)
        if call_match is None:
            return None
        partial = match.group(2)
        if STRING_CALLS[call_match.group(1)] == "classes":
            return self._value_completions(self._classes(partial), partial, "loaded Java class")
        return self._value_completions(self._modules(partial), partial, "loaded module")

    def _fk_completions(self, expression: str, partial: str) -> list[Completion]:
        # Filter by the typed text in the agent before capping, or big trees (1000+ exports) lose matches.
        needle = json.dumps(partial.lower())
        values = self._evaluate_json(
            f"(() => {{ let object; try {{ object = {expression}; }} catch (_) {{ return []; }} "
            "if (object == null) return []; "
            "let keys = Object.getOwnPropertyNames(object); "
            "const prototype = Object.getPrototypeOf(object); "
            "if (prototype != null) keys = keys.concat(Object.getOwnPropertyNames(prototype)); "
            f"return Array.from(new Set(keys)).filter(key => key.toLowerCase().includes({needle}))"
            f".slice(0, {MAX_ITEMS}).map(key => {{ "
            "let value; try { value = object[key]; } catch (_) { return [key, \"unknown\"]; } "
            "const kind = typeof value; "
            "return [key, kind === \"function\" ? `function (${value.length} args)` : kind]; }); })()"
        )
        if not isinstance(values, list):
            return []
        return [
            Completion(name, -len(partial), display_meta=meta)
            for item in values
            if isinstance(item, list)
            and len(item) == 2
            and isinstance(item[0], str)
            and isinstance(item[1], str)
            and (name := item[0])
            and (meta := item[1])
            and self._is_valid_name(name)
            and self._pattern_matches(partial, name)
            and (partial != "" or not name.startswith("_"))
        ]

    def _modules(self, partial: str) -> list[str]:
        needle = json.dumps(partial.lower())
        return self._cached(
            ("modules", partial.lower()),
            lambda: self._string_list(
                f"Process.enumerateModules().map(module => module.name)"
                f".filter(name => name.toLowerCase().includes({needle})).slice(0, {MAX_ITEMS})"
            ),
        )

    def _exports(self, module_name: str, partial: str) -> list[str]:
        module = json.dumps(module_name)
        needle = json.dumps(partial.lower())
        return self._cached(
            ("exports", module_name, partial.lower()),
            lambda: self._string_list(
                f"Process.getModuleByName({module}).enumerateExports().map(item => item.name)"
                f".filter(name => name.toLowerCase().includes({needle})).slice(0, {MAX_ITEMS})"
            ),
        )

    def _classes(self, partial: str) -> list[str]:
        needle = json.dumps(partial.lower())
        return self._cached(
            ("classes", partial.lower()),
            lambda: self._string_list(
                "Java.available ? Java.performNow(() => Java.enumerateLoadedClassesSync()"
                f".filter(name => name.toLowerCase().includes({needle})).slice(0, {MAX_ITEMS})) : []"
            ),
        )

    def _methods(self, class_name: str, partial: str) -> list[str]:
        class_literal = json.dumps(class_name)
        needle = json.dumps(partial.lower())
        return self._cached(
            ("methods", class_name, partial.lower()),
            lambda: self._string_list(
                "Java.available ? Java.performNow(() => { "
                f"const wrapper = Java.use({class_literal}); "
                "const names = Array.isArray(wrapper.$ownMembers) "
                "? wrapper.$ownMembers : Object.getOwnPropertyNames(wrapper); "
                f"return Array.from(new Set(names)).filter(name => name.toLowerCase().includes({needle}))"
                f".slice(0, {MAX_ITEMS}); }}) : []"
            ),
        )

    def _string_list(self, expression: str) -> list[str]:
        values = self._evaluate_json(expression)
        if not isinstance(values, list):
            return []
        return [value for value in values if isinstance(value, str)][:MAX_ITEMS]

    def _value_completions(
        self, values: list[str], partial: str, display_meta: str
    ) -> list[Completion]:
        return [
            Completion(value, -len(partial), display_meta=display_meta)
            for value in values
            if self._pattern_matches(partial, value)
        ]

    def _cached(self, key: tuple[str, ...], load: Callable[[], list[Any]]) -> list[Any]:
        now = time.monotonic()
        cached = self._cache.get(key)
        if cached is not None and now - cached[0] < CACHE_SECONDS:
            return cached[1]
        value = load()
        self._cache[key] = (now, value)
        return value

    def _evaluate_json(self, expression: str) -> Any:
        wrapped = (
            "(() => { try { const value = ("
            + expression
            + "); const text = JSON.stringify(value); "
            + f"return typeof text === \"string\" && text.length <= {MAX_JSON_CHARS} ? text : \"[]\"; "
            + '} catch (_) { return "[]"; } })()'
        )
        result: queue.Queue[Any] = queue.Queue(maxsize=1)

        def evaluate() -> None:
            try:
                reactor = getattr(self._repl, "_reactor", None)
                cancellable = getattr(reactor, "io_cancellable", None)
                with cancellable if cancellable is not None else nullcontext():
                    value_type, value = self._repl._evaluate_expression(wrapped)
                tree = value[0]
                if value_type == "error" or tree[0] != repl_inspect.STRING:
                    result.put(None)
                    return
                result.put(json.loads(tree[1]))
            except Exception:
                result.put(None)

        worker = threading.Thread(target=evaluate, daemon=True)
        worker.start()
        worker.join(EVAL_TIMEOUT_SECONDS)
        if worker.is_alive() or result.empty():
            return None
        return result.get_nowait()


class _SelfCheckRepl:
    _magic_command_args: dict[str, Any] = {}

    def __init__(self, script: frida.core.Script) -> None:
        self._script = script

    def _evaluate_expression(self, expression: str) -> tuple[str, tuple[list[Any], bytes]]:
        try:
            value = self._script.exports_sync.fk_evaluate(expression)
            return "string", ([repl_inspect.STRING, value], b"")
        except Exception as error:
            return "error", ([repl_inspect.ERROR, type(error).__name__, str(error), ""], b"")

    def _print(self, _value: Any) -> None:
        pass


def _completion_texts(completer: FkCompleter, source: str) -> list[str]:
    document = Document(source, cursor_position=len(source))
    event = CompleteEvent(completion_requested=True)
    return [completion.text for completion in completer.get_completions(document, event)]


def self_check() -> None:
    agent_path = Path(__file__).resolve().parents[1] / "dist" / "agent.debug.js"
    if not agent_path.is_file():
        raise RuntimeError("dist/agent.debug.js is missing; run npm run build:agent:debug first")

    ping = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32" / "PING.EXE"
    device = frida.get_local_device()
    pid: int | None = None
    session: frida.core.Session | None = None
    try:
        pid = device.spawn([str(ping), "127.0.0.1", "-t"])
        session = device.attach(pid)
        agent_script = session.create_script(
            agent_path.read_text(encoding="utf-8"), name="fk-repl-agent"
        )
        agent_script.on("message", lambda _message, _data: None)
        agent_script.load()
        evaluator_script = session.create_script(
            # Scripts do not share globals, so stub $fk here: this still executes the JS that
            # _fk_completions generates (a syntax error there would return no completions).
            'globalThis.$fk = { mods: { KERNEL32_DLL: { Sleep() {}, SleepEx() {}, Beep() {} } } }; '
            'rpc.exports.fkEvaluate = expression => Script.evaluate('
            '"/fk-repl-self-check.js", expression);',
            name="fk-repl-self-check",
        )
        evaluator_script.load()
        device.resume(pid)

        completer = FkCompleter(_SelfCheckRepl(evaluator_script))
        checks = [
            (".tr", "trace"),
            (".trace KERN", "KERNEL32.DLL"),
            (".trace KERNEL32.DLL Sle", "Sleep"),
            ('Process.getModuleByName("kern', "KERNEL32.DLL"),
            ("$fk.mods.KERNEL32_DLL.Sle", "Sleep"),
        ]
        for source, expected in checks:
            actual = _completion_texts(completer, source)
            if not any(expected.lower() in value.lower() for value in actual):
                raise AssertionError(f"{source!r}: expected {expected!r}, got {actual[:10]!r}")
            print(f"PASS {source!r} -> {expected}")

        # Call the $fk path directly: get_completions falls back to the base completer on [] and would hide a bug here.
        direct = completer._fk_completions("$fk.mods.KERNEL32_DLL", "Sle")
        if not any(c.text == "Sleep" and c.display_meta_text for c in direct):
            raise AssertionError(f"$fk completion query returned {[c.text for c in direct]!r}")
        print("PASS $fk query runs in the agent and returns Sleep with display_meta")
    finally:
        if session is not None:
            session.detach()
        if pid is not None:
            try:
                device.kill(pid)
            except frida.ProcessNotFoundError:
                pass


def _warn_if_unsupported_version() -> None:
    version = importlib.metadata.version("frida-tools")
    if not version.startswith("14."):
        print(
            f"warning: fk-repl targets frida-tools 14.x; found {version}",
            file=sys.stderr,
        )


def main() -> None:
    _warn_if_unsupported_version()
    if sys.argv[1:] == ["--self-check"]:
        try:
            self_check()
        except Exception as error:
            print(f"FAIL {error}", file=sys.stderr)
            raise SystemExit(1) from error
        return

    original_completer = frida_repl.FridaCompleter
    frida_repl.FridaCompleter = FkCompleter
    try:
        app = frida_repl.REPLApplication()
        app.run()
    finally:
        frida_repl.FridaCompleter = original_completer


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
