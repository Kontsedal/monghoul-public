// A `with { type: 'file' }` import of a WASM asset gives its path. The parser
// adapter references this file, so every project that compiles the adapter sees it.
declare module '*.wasm' {
  const path: string;
  export default path;
}
