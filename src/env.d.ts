// Import suffixes handled by scripts/build.mjs.
declare module "*?worker" {
  const source: string;
  export default source;
}
declare module "*?raw" {
  const text: string;
  export default text;
}
declare module "*?base64" {
  const data: string;
  export default data;
}
declare const __BUILD_ID__: string;
