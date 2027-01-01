/// <reference types="vite/client" />

/** The path of the site's account service, from the build (STUDIO_ACCOUNT_SERVICE, vite.config.ts); "" for none. */
declare const __ACCOUNT_SERVICE__: string;

/** The version of the program that carries this build of the page; "" for every other. */
declare const __INSTALLED__: string;
/** Whether this checkout has that program, which a development server's page may then look for (vite.config.ts). */
declare const __LOCAL_PROGRAM__: boolean;

/** What is new in the installed studio alone (a changelog of its own), empty in every other build (vite.config.ts). */
declare module "virtual:program-news" {
  const text: string;
  export default text;
}

/** Host apps' modules at development time (vite.config.ts, docs/hosts.md); a build carries none. */
declare module "virtual:studio-hosts" {
  export const hosts: { name: string; root: string; setpieces: boolean; assets: boolean; load: () => Promise<unknown>; script: (file: string, version?: number) => Promise<unknown> }[];
}

/** Plugins kept in other repos, at development time (vite.config.ts, plugins/README.md); a build carries none. */
declare module "virtual:studio-plugins" {
  export const outside: { manifest: import("./lib/plugins/plugins.ts").PluginManifest; load: () => Promise<unknown> }[];
}
