// Types for gen-records.mjs, for the web tests that import it (records.test.ts, gen-records.test.ts).
export function formatJson(value: unknown, indent?: number): string;
export function generateRecord(input: {
  annotation: object;
  measure: object;
  captureOrder: string[];
  measuresPath: string;
  tolerance: object;
}): {
  status: string;
  content: { w: number };
  source: object;
  regions: { id: string; w?: number; h?: number; gladOS?: [number, number, number, number] }[];
  gaps: Record<string, number>;
  tolerance: Record<string, number>;
  row_align?: Record<string, string>;
  order: string[][];
  states: object;
  [key: string]: unknown;
};
export function specSource(screen: string): string;
export function generate(opts?: object): Promise<Record<string, string>>;
export function diffRecords(opts?: object): Promise<string[]>;
