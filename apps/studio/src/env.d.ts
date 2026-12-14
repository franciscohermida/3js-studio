/// <reference types="vite/client" />

/** Host apps' modules at development time (vite.config.ts, docs/hosts.md); a build carries none. */
declare module "virtual:studio-hosts" {
  export const hosts: { name: string; root: string; setpieces: boolean; assets: boolean; load: () => Promise<unknown>; script: (file: string, version?: number) => Promise<unknown> }[];
}
