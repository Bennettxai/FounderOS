import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-500.css';
import '@fontsource/jetbrains-mono/latin-700.css';
import '@fontsource/jetbrains-mono/latin-ext-400.css';
import '@fontsource/jetbrains-mono/latin-ext-500.css';
import '@fontsource/jetbrains-mono/latin-ext-700.css';
import '@xterm/xterm/css/xterm.css';
import './index.css';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { appearance, applyAppearance } from './shell/appearance';

applyAppearance();
appearance.subscribe(applyAppearance);

// xterm measures its cell size when a terminal opens, so the font must be
// loaded first. The files are local; the timeout only guards a broken build.
const fonts = Promise.all([
  document.fonts.load("400 13px 'JetBrains Mono'"),
  document.fonts.load("700 13px 'JetBrains Mono'"),
]);
const giveUp = new Promise((resolve) => setTimeout(resolve, 1500));

void Promise.race([fonts, giveUp])
  .catch(() => undefined)
  .then(() => {
    createRoot(document.getElementById('root')!).render(<App />);
  });
