/** Only display short, non-sensitive labels from machines, system counters and usage records. */
export function usageLabel(name: string, fallback: string) {
  return /[@/\\\p{Cc}]|\b(?:sk[-_]|gh[pousr]_|github_pat_|xox[baprs]-|AKIA[\w]{12,}|bearer\s)|[a-f\d]{8}-[a-f\d-]{27}|[\w]{32,}/iu.test(name)
    ? fallback : name.trim().replace(/[\u2013\u2014]/g, '-').slice(0, 160);
}
