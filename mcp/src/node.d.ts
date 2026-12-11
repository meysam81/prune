// The few Node members prune-mcp uses, as modules: nothing global is declared. The project
// carries no @types/node (see src/lib/node-test.d.ts).
declare module "node:fs" {
  export function readFileSync(path: string, encoding: "utf8"): string;
}

declare module "node:process" {
  const process: {
    env: Record<string, string | undefined>;
    versions: { node: string };
    stdout: { write(text: string, cb: () => void): boolean };
    stderr: { write(text: string): boolean };
    stdin: { once(event: "end" | "close", cb: () => void): void };
    once(event: "SIGINT" | "SIGTERM", cb: () => void): void;
    exit(code: number): never;
  };
  export default process;
}
