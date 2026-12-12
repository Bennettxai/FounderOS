/** Every Lab sentence the screens print (M03 §3, GladOS 01 LAB_COPY). The UI computes no text. */
export const LAB_COPY = {
  notEnough: "not enough yet",
  notReported: "Not reported",
  notAgeMatched: "(not age-matched yet)",
  chanceUntil20: "at chance until n 20",
  readOnly: "Sample data is a read-only preview. Connect Apify to work on real data.",
  banner: {
    not_configured: "Content Lab needs an Apify key",
    not_configured_body: "It reads public posts from your accounts and the creators you track through Apify.",
    empty: "Add your accounts to start. The first run reads your last 30 posts per account.",
    thin: 'Thin data: numbers with fewer than 5 posts behind them say "not enough yet" until more are read.',
    running: "A run is in progress.",
    degraded: (provider: string) => `${provider} is failing, so the steps that use it are paused.`,
  },
  addApifyFirst: "Add an Apify key in Connections first.",
  generate: {
    ready: "Writes 24, keeps the 10 most different.",
    noMaterial: "Generate needs scraped posts first. Run a sync.",
    full: "30 open ideas. Use or dismiss some first.",
  },
  studioOff: "Studio is switched off in Settings.",
  dualHighGate: "not enough yet",
  playbookHidden: (n: number) => `${n} more hidden: interval crosses 1 or failed the check`,
  playbookGate: (family: string, cases: number, controls: number, eta: string | null) =>
    `${family} needs 8 breakouts and 8 controls before it gets a profile (now ${cases} and ${controls}).${eta ? ` At the recent pace that is about ${eta}.` : ""}`,
  ledgerLine: (graded: number, pct: string, n: number) =>
    n < 5
      ? `Predictions this month: ${graded} graded, pairwise not enough yet (n ${n})`
      : `Predictions this month: ${graded} graded, pairwise ${pct} (n ${n}${n < 20 ? ", at chance until n 20" : ""})`,
  spread: (pct: number | null, n: number) => (pct === null ? `Spread: not enough yet (n ${n}).` : `ideas are ${pct}% alike`),
  synced: (text: string | null) => (text ? `Synced ${text}` : "Not synced yet"),
} as const;
