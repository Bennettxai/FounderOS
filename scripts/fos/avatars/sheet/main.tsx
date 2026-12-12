import { createRoot } from 'react-dom/client';
import { AgentAvatar } from '../../../../web/src/avatars/agent-avatar';
import { CHARACTERS, PALETTES } from '../../../../web/src/avatars/catalog';
import { AVATAR_STATES, STATE_LABEL } from '../../../../web/src/avatars/state';
import './sheet.css';

/**
 * W05-19: the avatar sheet for Brody. Every character in every state (the
 * still pose each state holds under reduced motion, so a picture shows it),
 * then every character in each palette, wearing each accessory it fits.
 * Rendered by scripts/fos/avatars/sheet.mjs from a production build.
 */
function Sheet() {
  return (
    <main className="flex flex-col gap-10 p-10" data-testid="sheet">
      <header className="flex flex-col gap-1">
        <h1 className="text-[28px] font-light">Agent avatars</h1>
        <p className="text-g-muted">Twelve characters, eight states, five palettes, five accessories. Drawn with kit tokens only.</p>
      </header>
      <section className="flex flex-col gap-3">
        <h2 className="text-[15px] font-medium">States</h2>
        <table className="border-separate border-spacing-x-5 border-spacing-y-3">
          <thead>
            <tr>
              <th />
              {AVATAR_STATES.map((s) => (
                <th key={s} className="text-start text-[11.5px] font-normal text-g-muted">
                  {STATE_LABEL[s]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {CHARACTERS.map((c, i) => (
              <tr key={c.key}>
                <td className="pe-2 text-[13.5px]">{c.name}</td>
                {AVATAR_STATES.map((s) => (
                  <td key={s}>
                    <AgentAvatar
                      agent={{ id: `sheet-${c.key}`, name: c.name }}
                      choice={{ character: c.key, palette: PALETTES[i % PALETTES.length]!.key, accessory: null }}
                      size="xl"
                      state={s}
                      showStatus
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-[15px] font-medium">Palettes and accessories</h2>
        <table className="border-separate border-spacing-x-5 border-spacing-y-3">
          <thead>
            <tr>
              <th />
              {PALETTES.map((p) => (
                <th key={p.key} className="text-start text-[11.5px] font-normal text-g-muted">
                  {p.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {CHARACTERS.map((c) => {
              const wear = [null, ...c.accessories];
              return (
                <tr key={c.key}>
                  <td className="pe-2 text-[13.5px]">
                    {c.name}
                    <div className="text-[11px] text-g-muted">{c.silhouette}</div>
                  </td>
                  {PALETTES.map((p, j) => {
                    const acc = wear[j % wear.length] ?? null;
                    return (
                      <td key={p.key}>
                        <div className="flex flex-col items-start gap-1">
                          <AgentAvatar agent={{ id: `sheet-${c.key}-${p.key}`, name: c.name }} choice={{ character: c.key, palette: p.key, accessory: acc }} size="xl" state="idle" />
                          <span className="text-[11px] text-g-muted">{acc ?? 'none'}</span>
                        </div>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Sheet />);
