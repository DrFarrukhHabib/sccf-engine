/** Vite's `?raw` imports: a file's text as a string (used to run migration SQL in tests). */
declare module "*.sql?raw" {
  const text: string;
  export default text;
}
declare module "*.toml?raw" {
  const text: string;
  export default text;
}
