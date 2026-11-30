export declare const DEFAULT_MANIFEST: { permissions: string[] };
export interface BuildPageOptions {
  /** Entry module, relative to the repository root. */
  entry: string;
  /** Output folder, relative to the repository root. */
  out: string;
  title: string;
  file: string;
  dev: boolean;
  manifest: { permissions: string[] };
}
export declare function buildPage(opts: BuildPageOptions): Promise<{ outFile: string; bytes: number; ms: number; watchFiles: Set<string> }>;
