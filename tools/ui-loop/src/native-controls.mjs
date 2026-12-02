/** Make OS-owned select menus capturable without changing the application or choosing for a tester. */
export function installNativeControls() {
  let host, shadow, source, choices = [], active = -1, pending;

  /* Browser menu helpers */
  const close = () => { host?.remove(); host = shadow = source = undefined; choices = []; active = -1; };
  const enabled = option => !option.disabled && !option.parentElement?.disabled;
  const visible = option => !option.hidden && !option.parentElement?.hidden && getComputedStyle(option).display !== 'none';
  const highlight = index => {
    active = index;
    for (const button of shadow.querySelectorAll('[data-option]')) {
      button.setAttribute('aria-selected', Number(button.dataset.option) === active ? 'true' : 'false');
    }
    shadow.querySelector(`[data-option="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  };
  const choose = index => {
    const option = source?.options[index];
    if (!source?.isConnected || source.disabled || !option || !enabled(option) || !visible(option)) throw new Error('Dropdown changed; reopen it.');
    pending = { element: source, index, label: option.label };
    close();
  };
  const open = select => {
    close();
    if (select.disabled || select.multiple || select.size > 1) return false;
    select.focus(); source = select;
    choices = Array.from(select.options).map((option, index) => ({ option, index })).filter(({ option }) => visible(option));
    host = document.createElement('div');
    host.dataset.uiLoopNativeMenu = '';
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none';
    shadow = host.attachShadow({ mode: 'open' });
    const rect = select.getBoundingClientRect();
    const width = Math.min(Math.max(rect.width, 300), innerWidth - 24);
    const height = Math.min(380, innerHeight - 32);
    const left = Math.max(12, Math.min(rect.left, innerWidth - width - 12));
    const top = rect.bottom + height < innerHeight ? rect.bottom : Math.max(12, rect.top - height);
    const style = document.createElement('style');
    style.textContent = `:host{all:initial}section{pointer-events:auto;position:fixed;left:${left}px;top:${top}px;width:${width}px;max-height:${height}px;overflow:auto;background:white;color:#171717;border:1px solid #777;border-radius:6px;box-shadow:0 6px 20px #0004;font:16px/1.4 system-ui,sans-serif}header{font-size:12px;padding:6px 10px;border-bottom:1px solid #ddd;color:#555}button{font:inherit;display:block;width:100%;border:0;border-radius:0;text-align:left;white-space:normal;background:white;color:#171717;padding:9px 12px}button[aria-selected=true]{background:#dceafa}button:disabled{color:#777}p{margin:0;padding:8px 10px 3px;font-size:13px;font-weight:600}`;
    shadow.append(style);
    const menu = document.createElement('section'); menu.setAttribute('role', 'listbox'); menu.setAttribute('aria-label', 'Browser dropdown');
    const header = document.createElement('header'); header.textContent = 'Browser dropdown'; menu.append(header);
    let previousGroup;
    for (const { option, index } of choices) {
      const group = option.parentElement?.tagName === 'OPTGROUP' ? option.parentElement : undefined;
      if (group && group !== previousGroup) { const title = document.createElement('p'); title.textContent = group.label; menu.append(title); }
      previousGroup = group;
      const button = document.createElement('button'); button.type = 'button'; button.dataset.option = String(index);
      button.setAttribute('role', 'option'); button.disabled = !enabled(option); button.textContent = option.label;
      menu.append(button);
    }
    // Native dialogs make everything outside their top layer inert, regardless of z-index.
    shadow.append(menu); (select.closest('dialog[open]') ?? document.documentElement).append(host);
    // Place short menus next to their control rather than reserving the full scroll height.
    const menuHeight = menu.getBoundingClientRect().height;
    menu.style.top = `${rect.bottom + menuHeight <= innerHeight - 12 ? rect.bottom : Math.max(12, rect.top - menuHeight)}px`;
    highlight(select.selectedIndex);
    return true;
  };
  /* End browser menu helpers */

  window.__uiLoopNativeControls = {
    dismiss: close,
    openFocused() { return document.activeElement instanceof HTMLSelectElement ? open(document.activeElement) : false; },
    click(x, y) {
      const menuTarget = shadow?.elementFromPoint(x, y)?.closest('[data-option]');
      if (menuTarget) { if (!menuTarget.disabled) choose(Number(menuTarget.dataset.option)); return true; }
      const element = document.elementFromPoint(x, y)?.closest('select');
      close();
      return element ? open(element) : false;
    },
    key(key) {
      if (!source) return false;
      if (key === 'Escape' || key === 'Tab' || key === 'Shift+Tab') { close(); return key === 'Escape'; }
      if (key === 'Enter' || key === 'Space') { if (active >= 0) choose(active); return true; }
      const indices = choices.filter(({ option }) => enabled(option)).map(({ index }) => index);
      const position = indices.indexOf(active);
      let next;
      if (key === 'ArrowDown') next = indices[Math.min(position + 1, indices.length - 1)];
      if (key === 'ArrowUp') next = indices[Math.max(position - 1, 0)];
      if (key === 'Home') next = indices[0];
      if (key === 'End') next = indices.at(-1);
      if (next !== undefined) { highlight(next); return true; }
      return false;
    },
    type(text) {
      if (!source) return false;
      const match = choices.find(({ option }) => enabled(option) && option.label.toLowerCase().startsWith(text.toLowerCase()));
      if (match) highlight(match.index);
      return true;
    },
    scroll(y) { if (!source) return false; shadow.querySelector('section').scrollBy(0, y); return true; },
    take() { const selection = pending; pending = undefined; return selection; },
    describe() { return source ? { open: true, labels: choices.map(({ option }) => option.label) } : { open: false }; },
  };
}

/** Use the original DOM control so React, validation, and backend mutations run normally. */
export async function applyNativeSelection(page) {
  const handle = await page.evaluateHandle(() => window.__uiLoopNativeControls?.take() ?? null);
  try {
    const selection = await handle.evaluate(value => value && ({ index: value.index, label: value.label }));
    if (!selection) return null;
    const element = (await handle.getProperty('element')).asElement();
    try { await element.selectOption({ index: selection.index }, { timeout: 3000 }); }
    finally { await element.dispose(); }
    return selection;
  } finally { await handle.dispose(); }
}
