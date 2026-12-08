import { readPublicEnv } from "./build-env";

export type Config = { apiUrl: string | null };

export function readConfig(env: Record<string, string | undefined>): Config {
  return { apiUrl: readPublicEnv(env, "build").apiUrl };
}

export const config: Config = readConfig({
  PUBLIC_API_URL: import.meta.env.PUBLIC_API_URL,
});
