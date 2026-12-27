import { tokenizeCommand } from '../src/sidepanel-helpers.js';

const shapes = {
  agents: 'M9 3H4v6h5zM20 3h-6v6h6zM9 14H4v6h5zM20 14h-6v6h6z',
  prompts: 'M4 6l6 6-6 6m9 0h7',
  help: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M9 9a3 3 0 1 1 5 2l-2 2v1m0 3v.1',
  down: 'M6 9l6 6 6-6',
  power: 'M12 2v10M6 5.5a9 9 0 1 0 12 0',
  pulse: 'M2 12h5l3-8 4 16 3-8h5',
  usage: 'M3 20h18M6 16v-5m6 5V4m6 12V8',
  dom: 'M7 6l-5 6 5 6m10-12 5 6-5 6M14 4l-4 16',
  page: 'M5 2h9l5 5v15H5zM14 2v6h5M9 12h6M9 16h5',
  input: 'M4 3l16 8-7 2-2 7zM14 14l6 6',
  sensitive: 'M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3m-4 5v2',
  layout: 'M3 3h18v18H3zM3 10h18M10 10v11',
  screenshot: 'M3 6h5l2-3h4l2 3h5v14H3z M16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  styles: 'M5 4h14v7H5zM19 7h3v7H12v3m-1 0h2v5h-2z',
  copy: 'M8 8h12v13H8zM4 16H3V3h12v1',
  link: 'M9 15l6-6m-3-2 3-3a4.24 4.24 0 0 1 6 6l-4 4a4 4 0 0 1-5 1M12 17l-3 3a4.24 4.24 0 0 1-6-6l4-4a4 4 0 0 1 5-1',
  caller:
    'M5 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2zM12 7V3H9M8 12v3m8-3v3',
  size: 'M12 2l10 5-10 5L2 7zM2 12l10 5 10-5M2 17l10 5 10-5',
  check: 'M4 12l5 5L20 6',
  aligned: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M7 12l3.5 3.5 6.5-7',
  warning: 'M10.2 3.5a2 2 0 0 1 3.6 0l8 14.5a2 2 0 0 1-1.8 3H4a2 2 0 0 1-1.8-3zM12 9v4.5m0 3.5v.1',
  critical: 'M7.5 1h9L23 7.5v9L16.5 23h-9L1 16.5v-9zM10.6 6v8h2.8V6zM10.5 16.5v3h3v-3z',
  update: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  switch: 'M4 12h16m-6-6 6 6-6 6',
  network: 'M9 3h6v5H9zM3 16h6v5H3zm12 0h6v5h-6zM12 8v4m-6 4v-4h12v4',
  error: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 8v5m0 3v.1',
};
export function icon(name: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'glyph');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('viewBox', '0 0 24 24');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute(
    'd',
    Object.hasOwn(shapes, name) ? shapes[name as keyof typeof shapes] : shapes.page
  );
  svg.append(path);
  return svg;
}

/** Show a command with syntax colors. Its text content stays the exact command. */
export function renderCommand(element: HTMLElement, command: string): void {
  element.replaceChildren(
    ...tokenizeCommand(command).map(({ text, kind }) => {
      if (!kind) return text;
      const token = document.createElement('span');
      token.className = `code-${kind}`;
      token.textContent = text;
      return token;
    })
  );
}

/** A copy button for a command. Use copyText for prose. */
export function copyCommand(command: string, step?: number) {
  const button = copyText(command, step);
  renderCommand(button.querySelector('code')!, command);
  return button;
}

export function copyText(value: string, step?: number) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'copy-step';
  button.title = `Copy ${value}`;
  button.setAttribute('aria-label', `${step ? `Step ${step}: ` : ''}Copy ${value}`);
  if (step) {
    const number = document.createElement('span');
    number.textContent = String(step);
    button.append(number);
  }
  const text = document.createElement('code');
  text.textContent = value;
  const result = document.createElement('span');
  result.setAttribute('role', 'status');
  button.append(text, icon('copy'), result);
  let reset: ReturnType<typeof setTimeout>;
  button.addEventListener('click', async () => {
    clearTimeout(reset);
    try {
      await navigator.clipboard.writeText(value);
      result.textContent = 'Copied';
    } catch {
      result.textContent = 'Copy failed';
    }
    reset = setTimeout(() => {
      result.textContent = '';
    }, 1600);
  });
  return button;
}

export function versionLabel(version: string | null): string {
  return version ? `v${version.replace(/-dev\.[a-f0-9]+$/iu, '-dev')}` : 'Unknown';
}

export function pageAddress(url: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'page-address';
  button.setAttribute('aria-label', 'Copy page URL');
  button.title = url;
  const address = document.createElement('span');
  address.textContent = url.replace(/^https:\/\//iu, '');
  const status = document.createElement('span');
  status.className = 'visually-hidden';
  status.setAttribute('role', 'status');
  const glyph = icon('copy');
  button.append(address, glyph, status);
  let feedback = glyph;
  let reset: ReturnType<typeof setTimeout>;
  button.addEventListener('click', async () => {
    let copied = false;
    try {
      await navigator.clipboard.writeText(url);
      copied = true;
    } catch {
      // Keep the full address available in the tooltip if clipboard access fails.
    }
    clearTimeout(reset);
    const next = icon(copied ? 'check' : 'error');
    feedback.replaceWith(next);
    feedback = next;
    status.textContent = copied ? 'Page URL copied' : 'Copy failed';
    reset = setTimeout(() => {
      feedback.replaceWith(glyph);
      feedback = glyph;
      status.textContent = '';
    }, 1500);
  });
  return button;
}
