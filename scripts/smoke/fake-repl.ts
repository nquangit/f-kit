export interface QuickCommandSpec {
  minArity: number;
  onInvoke(...args: string[]): unknown;
}

export const quickCommands = new Map<string, QuickCommandSpec>();

(globalThis as unknown as {
  REPL: { registerQuickCommand(name: string, spec: QuickCommandSpec): void };
}).REPL = {
  registerQuickCommand(name, spec) {
    quickCommands.set(name, spec);
  }
};
