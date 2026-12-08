// The unit tests start a real loopback HTTP server. The project carries no @types/node and no
// dependency may be added, so this declares only the few members those tests use.
declare module "node:http" {
  export interface IncomingMessage {
    method?: string;
    url?: string;
    headers: Record<string, string | string[] | undefined>;
    on(event: "data", cb: (chunk: Uint8Array) => void): this;
    on(event: "end", cb: () => void): this;
  }
  export interface ServerResponse {
    destroyed: boolean;
    destroy(): void;
    writeHead(status: number, headers?: Record<string, string>): this;
    write(chunk: string | Uint8Array): boolean;
    end(chunk?: string | Uint8Array): this;
  }
  export interface Server {
    listen(port: number, host: string, cb: () => void): this;
    address(): { port: number } | string | null;
    close(cb: (err?: Error) => void): this;
    closeAllConnections(): void;
  }
  export function createServer(
    handler: (req: IncomingMessage, res: ServerResponse) => void,
  ): Server;
}
