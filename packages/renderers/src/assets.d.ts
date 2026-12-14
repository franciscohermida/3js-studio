// A file's URL, as Vite gives it.
declare module "*.tza?url" {
  const url: string;
  export default url;
}
