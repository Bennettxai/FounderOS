import { useQuery } from '@tanstack/react-query';
import { SettingsCard } from '@/components/settings';
import { AppearancePicker } from '@/components/ui/appearance-picker';
import { ErrorLine } from '@/components/ui/error-line';
import { Muted } from '@/components/ui/typography';
import { APPEARANCE_KEY, settingsAppearanceStore } from '@/lib/appearance-sync';

/**
 * Appearance (§3.4): the library picker, inline. A change applies at once
 * (Ground Shift) and the frame's appearance sync saves it to the server and
 * the cookie mirror, without the save bar. It works from the cookie when the
 * server is down; then the copy here is on this device only.
 */
export function AppearanceTab() {
  // The frame's appearance sync owns this query; this reads the same cache entry.
  const server = useQuery({ queryKey: APPEARANCE_KEY, queryFn: settingsAppearanceStore.load, retry: false, staleTime: 5 * 60_000 });
  return (
    <SettingsCard title="Appearance" description="Your own ground, accent, transparency and motion. Other people keep theirs.">
      <AppearancePicker />
      {server.error ? (
        <ErrorLine live>Your appearance couldn't be saved to the server, so it's kept on this device only. {server.error.message}</ErrorLine>
      ) : (
        <Muted>Saved to your account as you change it.</Muted>
      )}
    </SettingsCard>
  );
}
