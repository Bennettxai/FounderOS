import type { WebContents } from 'electron';

/** Change the preset menu without launching commands, then restore the default layout. */
export async function smokeAde(wc: WebContents) {
  await wc.executeJavaScript(`(async () => {
    const bar = '[data-panel="terminal"] [data-presets-bar]';
    const row = id => '[data-preset-row="' + id + '"]';
    const options = '[data-preset-options]';
    const order = () => [...document.querySelectorAll(bar + ' [data-preset]')].map(x => x.dataset.preset).join(',');
    const check = async (what, predicate) => {
      for (let tries = 0; tries < 50; tries++) {
        if (predicate()) return;
        await new Promise(resolve => setTimeout(resolve, 40));
      }
      throw new Error('Preset menu: ' + what);
    };
    const press = (selector, text) => {
      const button = text
        ? [...document.querySelectorAll(selector + ' button')].find(b => b.textContent.trim() === text)
        : document.querySelector(selector);
      if (!button || button.disabled) throw new Error('Preset control missing: ' + (text || selector));
      button.click();
    };
    const gear = () => press(bar + ' [aria-label="Terminal presets"]');
    gear();
    await check('open settings', () => document.querySelector(row('codex')));
    press('[aria-label="Move Codex up"]');
    await check('move Codex before Claude', () => order() === 'shell,codex,claude');
    const drag = new DataTransfer();
    const send = (el, type) => el.dispatchEvent(new DragEvent(type, { bubbles:true, cancelable:true, dataTransfer:drag }));
    const handle = document.querySelector(row('codex') + ' [draggable=true]');
    send(handle, 'dragstart');
    await check('begin preset drag', () => !send(document.querySelector(row('shell')), 'dragover'));
    send(document.querySelector(row('shell')), 'drop');
    send(handle, 'dragend');
    await check('drag Codex ahead of Shell', () => order() === 'codex,shell,claude');
    press('[aria-label="Show Shell in bar"]');
    press(options, 'Icons only');
    press(options, 'Split right');
    await check('compact launchers', () => order() === 'codex,claude' &&
      [...document.querySelectorAll(bar + ' [data-preset]')].every(b => b.ariaLabel && !b.textContent.trim()));
    press(options, 'Hide bar');
    await check('hide bar', () => !document.querySelector(bar));
    document.querySelector('[data-panel="terminal"] [aria-label="New tab"]').dispatchEvent(
      new PointerEvent('pointerdown', { bubbles:true, cancelable:true, button:0, pointerType:'mouse' }));
    await check('every command still in +', () => document.querySelectorAll('[data-add-tab]').length === 3);
    press('[data-toggle-presets]');
    await check('restore bar', () => order() === 'codex,claude');
    document.querySelector('[data-toggle-presets]').dispatchEvent(new KeyboardEvent('keydown', { key:'Escape', bubbles:true }));
    await check('close +', () => !document.querySelector('[data-toggle-presets]'));
    gear();
    await check('saved split target', () => document.querySelector('[aria-label="Preset launch"] button:last-child')?.ariaPressed === 'true');
    press(options, 'Reset');
    await check('reset', () => order() === 'shell,claude,codex' && document.querySelector(bar + ' [data-preset]').textContent === 'Shell');
    gear();
    await check('close settings', () => !document.querySelector(options));

    const terminal = document.querySelector('[data-panel="terminal"] .term-host[data-session-id]');
    const font = Number(terminal.dataset.terminalFont);
    press(bar + ' [data-terminal-settings]');
    await check('open full settings', () => document.querySelector('[data-settings-page="terminal"]') &&
      document.querySelectorAll('[data-settings-section]').length === 24);
    const input = document.querySelector('[data-settings-search]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'GPU RAM');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await check('search by hardware', () => document.querySelectorAll('[data-settings-section]').length === 1 &&
      document.querySelector('[data-settings-section="usage"]'));
    press('[data-settings-section="usage"]');
    await check('show matching hardware view', () => document.querySelector('[data-settings-page="usage"] [data-usage-resources][aria-pressed="true"]'));
    press('[data-usage-tokens]');
    await check('token usage inside settings', () => document.querySelector('[data-settings-page="usage"] [data-usage-tokens][aria-pressed="true"]'));
    press('[data-settings-section="hosts"]');
    await check('hosts', () => document.querySelector('[data-settings-page="hosts"]'));
    press('[data-settings-page="hosts"]', 'Machine resources');
    await check('hardware shortcut', () => document.querySelector('[data-usage-resources][aria-pressed="true"]') &&
      document.querySelector('[data-settings-page="usage"] [data-usage-machine]'));
    press('[data-settings-section="appearance"]');
    await check('appearance', () => document.querySelector('[data-settings-page="appearance"] [data-transparency]'));
    const veil = document.querySelector('#window-transparency');
    const pane = terminal.closest('[data-pane-kind="terminal"]');
    // xterm 6 paints this node. Paradev's viewport is always clear, even at 0%.
    const scrollable = terminal.querySelector('.xterm-scrollable-element');
    if (veil.value !== '20' || veil.max !== '50') throw new Error('Unexpected transparency range');
    for (const value of ['0', '40', '50', '20']) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(veil, value);
      veil.dispatchEvent(new Event('input', { bubbles: true }));
      const clear = value !== '0' && !window.matchMedia('(prefers-reduced-transparency: reduce)').matches;
      await check('window and terminal transparency ' + value, () =>
        document.documentElement.style.getPropertyValue('--window-transparency') === value + '%' &&
        [pane, scrollable].every(el => el && (getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)') === clear));
    }
    press('[aria-label="Increase font size"]');
    await check('live font size', () => Number(terminal.dataset.terminalFont) === font + 1);
    press('[aria-label="Decrease font size"]');
    await check('restore font size', () => Number(terminal.dataset.terminalFont) === font);
    // Main rejects Paradev links in a smoke run. Surface the failure without leaving the app.
    press('[data-paradev-settings="appearance"]');
    await check('blocked native settings link', () => document.querySelector('[data-settings-page="appearance"] [role="alert"]'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await check('Escape returns to the same terminal', () => !document.querySelector('[data-settings-popup]') &&
      terminal.isConnected && getComputedStyle(terminal).visibility === 'visible');
  })()`, true);
}
