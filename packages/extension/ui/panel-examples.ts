import { copyCommand } from './panel-controls.js';

const examples = [
  {
    art: 'testing',
    title: 'Turn checkout into a test',
    prompt:
      'Use BBX to walk through checkout. Stop before paying, then write an automated test for the flow.',
  },
  {
    art: 'docs',
    title: 'Write a how-to guide',
    prompt:
      'Follow this setup flow with Browser Bridge. Write a guide with a screenshot for each step.',
  },
  {
    art: 'dashboard',
    title: 'Build a performance dashboard',
    prompt:
      'Use BBX to build a dashboard showing this app’s p95 latency, throughput and error rate.',
  },
  {
    art: 'access',
    title: 'Review team access',
    prompt:
      'Use BBX to review this workspace. Flag admins inactive for 90 days and expired invitations.',
  },
  {
    art: 'research',
    title: 'Compare products',
    prompt:
      'Use Browser Bridge to compare prices and plan limits across my open tabs. Link to each source.',
  },
  {
    art: 'invoices',
    title: 'Export invoices to CSV',
    prompt:
      'Use BBX to collect dates, vendors and totals from every page of this invoice list into one CSV.',
  },
  {
    art: 'compare',
    title: 'Staging vs. production',
    prompt:
      'Use BBX to compare my staging and production tabs for layout, text and console differences.',
  },
  {
    art: 'devices',
    title: 'Test responsive layouts',
    prompt:
      'Use BBX to check this page at phone, tablet and desktop widths. Screenshot what breaks.',
  },
  {
    art: 'layout',
    title: 'Preview a redesign',
    prompt:
      'Use BBX to restyle this pricing section live. Show me the result, then give me the CSS.',
  },
  {
    art: 'keyboard',
    title: 'Check accessibility',
    prompt: 'Use BBX to check keyboard navigation and screen reader labels. Rank fixes by impact.',
  },
  {
    art: 'click',
    title: 'Debug a blocked click',
    prompt: 'Use Browser Bridge to find out why I can’t click this button.',
  },
  {
    art: 'form',
    title: 'Check form validation',
    prompt:
      'Use BBX to test this form with invalid data. Flag missing validation and stop before submitting.',
  },
  {
    art: 'network',
    title: 'Trace a failed request',
    prompt:
      'Use BBX to trace requests while I reproduce the bug. Explain which one failed and why.',
  },
];

export function renderExamples(section: HTMLElement): void {
  const hint = document.createElement('p');
  hint.textContent = 'Copy a prompt, then paste it into your agent.';
  const list = document.createElement('div');
  list.className = 'example-list';
  for (const { art, title, prompt } of examples) {
    const button = copyCommand(prompt);
    button.classList.add('example-cmd');
    button.title = 'Copy prompt';
    button.setAttribute('aria-label', `Copy prompt: ${title}`);
    button.setAttribute('aria-description', prompt);
    const image = document.createElement('img');
    image.src = `../assets/examples.svg#${art}`;
    image.alt = '';
    image.draggable = false;
    const heading = document.createElement('strong');
    heading.textContent = title;
    button.prepend(image, heading);
    list.append(button);
  }
  section.append(hint, list);
}
