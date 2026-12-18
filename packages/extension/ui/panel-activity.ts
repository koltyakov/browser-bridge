import type { ActionLogEntry, UiSnapshot } from '../src/sidepanel-runtime.js';
import {
  getActivitySourcePills,
  getActivitySourceTag,
  getActivityCaller,
  getActivityCallerTooltip,
} from '../src/sidepanel-helpers.js';
import { icon, pageAddress } from './panel-controls.js';
import { pingCount } from '../src/sidepanel-runtime.js';
import { canReportEstimates } from '../src/activity-estimates.js';
const ACTIVITY_HISTOGRAM_WINDOW_MS = 10 * 60 * 1000;
const ACTIVITY_HISTOGRAM_BUCKET_MS = 30 * 1000;
const ACTIVITY_HISTOGRAM_BARS = Math.floor(
  ACTIVITY_HISTOGRAM_WINDOW_MS / ACTIVITY_HISTOGRAM_BUCKET_MS
);
const ACTIVITY_HISTOGRAM_TICK_MS = 5 * 1000;
const ROW_ENTRY_MS = 240;
const ESTIMATE_HINT =
  'Estimated result text tokens using o200k_base. Image estimates use 32 × 32 pixel patches, capped at 1,536 per image. Provider usage varies.';
const HISTOGRAM_METHOD_FAMILIES = [
  'dom',
  'page',
  'layout',
  'style',
  'input',
  'patch',
  'capture',
  'other',
] as const;
function renderActionLogEntry(
  entry: ActionLogEntry,
  entries: ActionLogEntry[],
  index: number,
  repeatCount: number
): HTMLElement {
  const container = document.createElement('article');
  container.className = 'card activity-card';
  const group = entries.slice(index, index + repeatCount);

  const header = document.createElement('span');
  header.className = 'activity-header';

  const title = document.createElement('span');
  title.className = 'card-title activity-title';
  const methodLabel = document.createElement('span');
  methodLabel.className = 'activity-method';
  methodLabel.textContent = entry.method;
  methodLabel.title = entry.method;
  title.append(methodLabel);
  if (repeatCount > 1) {
    const count = document.createElement('span');
    count.className = 'activity-repeat-count';
    count.textContent = `×${repeatCount}`;
    title.append(count);
  }
  if (entry.method === 'health.ping' && entry.pingKind === 'diagnostic') {
    const pingKind = document.createElement('span');
    pingKind.className = 'activity-source-tag activity-ping-kind';
    pingKind.textContent = 'Diagnostic';
    pingKind.title = 'Full connection diagnostics requested with diagnostics: true.';
    title.append(pingKind);
  }
  const activitySourcePills = getActivitySourcePills(entry.source, entry.mcpEra);
  if (activitySourcePills.source) {
    const sourceTags = document.createElement('span');
    sourceTags.className = 'activity-source-tags';
    const sourceTag = document.createElement('span');
    sourceTag.className = 'activity-source-tag';
    sourceTag.textContent = activitySourcePills.source;
    const callerTooltip = [
      ...new Set(group.map((item) => getActivityCallerTooltip(item.caller)).filter(Boolean)),
    ].join('\n\n');
    if (callerTooltip) sourceTag.title = callerTooltip;
    sourceTags.append(sourceTag);
    if (activitySourcePills.version) {
      const versionTag = document.createElement('span');
      versionTag.className = 'activity-source-tag activity-version-tag';
      versionTag.dataset.version = activitySourcePills.version;
      versionTag.textContent = activitySourcePills.version;
      versionTag.title =
        activitySourcePills.version === 'v2'
          ? 'Modern stateless MCP (protocol revision 2026-07-28)'
          : 'Legacy MCP (protocol revision 2025-11-25 or earlier)';
      sourceTags.append(versionTag);
    }
    title.append(sourceTags);
  }
  const timestamp = document.createElement('span');
  timestamp.className = 'muted activity-time';
  timestamp.textContent = new Date(entry.at).toLocaleTimeString();

  header.append(title, timestamp);

  const footer = document.createElement('span');
  footer.className = 'activity-footer';

  const summary = document.createElement('span');
  summary.className = 'activity-summary';
  if (!entry.ok) summary.classList.add('activity-summary-error');
  const summaryText = document.createElement('span');
  summaryText.textContent = activitySummary(entry);
  summaryText.title = entry.summary;
  summary.append(summaryText);
  footer.append(summary);

  const badges = document.createElement('span');
  badges.className = 'activity-badges';

  if (entry.debuggerBacked) {
    badges.append(createActivityBadge('Debugger', 'activity-badge-warn'));
  }
  if (entry.overBudget) {
    badges.append(createActivityBadge('Truncated', 'activity-badge-warn'));
  }
  if (entry.hasScreenshot) {
    badges.append(createActivityBadge('Image', 'activity-badge-neutral'));
  }
  if (countRecentExpensiveRepeats(entries, index) >= 2) {
    badges.append(createActivityBadge('Repeat', 'activity-badge-warn'));
  }
  if (entry.sensitiveAccess) badges.append(createActivityBadge('Sensitive', 'sensitive'));

  if (badges.childElementCount) title.append(badges);

  const textTokens = totalTextTokens(group);
  const imageTokens = totalImageTokens(group);
  const parts: string[] = [];
  if (textTokens)
    parts.push(`≈${textTokens.toLocaleString()} ${imageTokens ? 'text' : 'text tok'}`);
  if (imageTokens) parts.push(`≈${imageTokens.toLocaleString()} image`);
  if (entry.nodeCount != null) parts.push(`${entry.nodeCount}n`);
  if (entry.imageBytes > 0) parts.push(`${formatByteCount(entry.imageBytes)} img`);
  if (entry.debuggerBacked) parts.push('cdp');
  if (parts.length) {
    const tokenLine = document.createElement('span');
    tokenLine.className = 'muted activity-tokens';
    if (textTokens || imageTokens) tokenLine.title = ESTIMATE_HINT;
    tokenLine.textContent = parts.join(' \u00b7 ');
    tokenLine.dataset.costClass = getActivityTokenCostClass(textTokens);
    footer.append(tokenLine);
  }

  const family = entry.method.split('.')[0];
  const kind = !entry.ok ? 'error' : entry.sensitiveAccess ? 'sensitive' : family;
  container.dataset.kind = kind;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'call';
  button.dataset.id = entry.id;
  const symbol = document.createElement('span');
  symbol.className = 'symbol';
  symbol.append(icon(kind === 'health' ? 'pulse' : kind));
  const body = document.createElement('span');
  body.className = 'call-body';
  body.append(header, footer);
  button.append(symbol, body, icon('down'));
  const info = details(entry, group, textTokens, imageTokens);
  info.id = `activity-detail-${index}`;
  button.setAttribute('aria-controls', info.id);
  container.append(button, info);
  return container;
}

function activitySummary(entry: ActionLogEntry): string {
  if (entry.method === 'health.ping') {
    switch (entry.summary) {
      case 'Connection check completed; window access is ready.':
        return 'Connection checked. Access is ready.';
      case 'Connection check completed; window access is disabled.':
        return 'Connection checked. Access is off.';
      case 'Connection check completed; window access is enabled but unavailable.':
        return 'Access is on but unavailable.';
      case 'Connection check completed.':
        return 'Connection checked.';
    }
  }
  if (entry.summary === 'Completed successfully.') {
    return entry.overBudget ? 'Partial result' : 'Completed';
  }
  return entry.summary.replace(
    /^(\d+) node\(s\) returned\.$/u,
    (_, count: string) => `${count} ${count === '1' ? 'node' : 'nodes'} returned`
  );
}

function createActivityBadge(label: string, className: string): HTMLElement {
  const badge = document.createElement('span');
  badge.className = `activity-badge ${className}`;
  badge.textContent = label;
  return badge;
}

function renderActivitySummary(
  activitySummaryTokens: HTMLElement,
  coverage: HTMLElement,
  entries: ActionLogEntry[]
): void {
  const totalTokens = totalTextTokens(entries);
  const images = totalImageTokens(entries);
  const eligible = entries.filter(
    (item) => item.source && !item.sensitiveAccess && canReportEstimates(item.method)
  );
  const reported = eligible.filter((item) => item.estimatedTextTokens !== undefined).length;
  coverage.hidden = reported === eligible.length;
  coverage.textContent = `Text estimates available for ${reported} of ${eligible.length} eligible calls`;
  if (totalTokens <= 0) {
    activitySummaryTokens.hidden = true;
    activitySummaryTokens.textContent = '';
    activitySummaryTokens.removeAttribute('data-cost-class');
    return;
  }

  activitySummaryTokens.hidden = false;
  activitySummaryTokens.title = ESTIMATE_HINT;
  activitySummaryTokens.textContent = images
    ? `≈${formatCompactCount(totalTokens)} text · ≈${formatCompactCount(images)} image`
    : `≈${formatCompactCount(totalTokens)} text tok`;
  activitySummaryTokens.dataset.costClass =
    totalTokens >= 100_000 ? 'extreme' : totalTokens >= 50_000 ? 'moderate' : 'cheap';
}

function formatByteCount(value: number): string {
  if (value < 1024) {
    return `${value} B`;
  }
  if (value < 10 * 1024) {
    return `${Math.round((value / 1024) * 10) / 10} KB`;
  }
  if (value < 1024 * 1024) {
    return `${Math.round(value / 1024)} KB`;
  }
  return `${Math.round((value / (1024 * 1024)) * 10) / 10} MB`;
}

function getEntryTextTokens(entry: ActionLogEntry): number {
  const tokens = entry.estimatedTextTokens ?? 0;
  return Number.isFinite(tokens) ? Math.max(0, tokens) : 0;
}

function totalTextTokens(entries: ActionLogEntry[]): number {
  return entries.reduce((total, item) => total + getEntryTextTokens(item), 0);
}

function totalImageTokens(entries: ActionLogEntry[]): number {
  return entries.reduce((sum, item) => sum + (item.estimatedImageTokens ?? 0), 0);
}

/** Snap the histogram window to the active bucket boundary so bars only shift
when the 30s bin rolls over instead of drifting on every refresh tick. */
function alignHistogramEndAt(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return ACTIVITY_HISTOGRAM_BUCKET_MS;
  }
  return Math.ceil(value / ACTIVITY_HISTOGRAM_BUCKET_MS) * ACTIVITY_HISTOGRAM_BUCKET_MS;
}

export type ActivityHistogramModel = {
  startAt: number;
  endAt: number;
  buckets: Array<{
    bucketStart: number;
    totalTokens: number;
    segments: Array<{ family: string; tokens: number }>;
  }>;
};

function buildActivityHistogram(entries: ActionLogEntry[]): ActivityHistogramModel {
  const latestAt = entries.reduce(
    (maxAt, entry) => Math.max(maxAt, Number.isFinite(entry.at) ? entry.at : 0),
    0
  );
  const endAt = alignHistogramEndAt(Math.max(Date.now(), latestAt));
  const startAt = endAt - ACTIVITY_HISTOGRAM_WINDOW_MS;
  const buckets = Array.from({ length: ACTIVITY_HISTOGRAM_BARS }, (_, index) => ({
    bucketStart: startAt + index * ACTIVITY_HISTOGRAM_BUCKET_MS,
    totalTokens: 0,
    segments: [],
  }));

  const bucketFamilies: Map<number, Map<string, number>> = new Map(
    buckets.map((_, index) => [index, new Map()])
  );
  for (const entry of entries) {
    const textTokens = getEntryTextTokens(entry);
    if (!textTokens) {
      continue;
    }
    if (!Number.isFinite(entry.at) || entry.at < startAt || entry.at > endAt) {
      continue;
    }

    const offset = bucketIndex(entry, startAt);
    const family = getHistogramMethodFamily(entry.method);
    const familyTotals = bucketFamilies.get(offset) as Map<string, number>;
    familyTotals.set(family, (familyTotals.get(family) ?? 0) + textTokens);
    buckets[offset].totalTokens += textTokens;
  }

  for (let index = 0; index < buckets.length; index += 1) {
    const familyTotals = bucketFamilies.get(index) as Map<string, number>;
    buckets[index].segments = HISTOGRAM_METHOD_FAMILIES.map((family) => ({
      family,
      tokens: familyTotals.get(family) ?? 0,
    })).filter((segment) => segment.tokens > 0) as (typeof buckets)[number]['segments'];
  }

  return {
    startAt,
    endAt,
    buckets,
  };
}

function renderActivityHistogram(
  histogram: ActivityHistogramModel,
  activityHistogram: HTMLElement,
  activityHistogramBars: HTMLElement,
  activityHistogramRange: HTMLElement
): void {
  const activeBuckets = histogram.buckets.filter((bucket) => bucket.totalTokens > 0);
  if (!activeBuckets.length) {
    activityHistogram.hidden = true;
    activityHistogramBars.replaceChildren();
    activityHistogramRange.textContent = '';
    return;
  }

  const maxTokens = Math.max(...histogram.buckets.map((bucket) => bucket.totalTokens), 1);
  activityHistogram.hidden = false;
  activityHistogramRange.textContent = '10m window · 30s bins';
  activityHistogramBars.replaceChildren(
    ...histogram.buckets.map((bucket) => createHistogramBar(bucket, maxTokens))
  );
}

function formatCompactCount(value: number): string {
  if (value >= 1000) {
    const compact = value >= 10000 ? Math.round(value / 1000) : Math.round(value / 100) / 10;
    return `${compact}k`;
  }
  return String(value);
}

function getActivityTokenCostClass(approxTokens: number): 'cheap' | 'moderate' | 'extreme' {
  return approxTokens >= 10_000 ? 'extreme' : approxTokens >= 5_000 ? 'moderate' : 'cheap';
}

function createHistogramBar(
  bucket: ActivityHistogramModel['buckets'][number],
  maxTokens: number
): HTMLElement {
  const bar = document.createElement('span');
  const ratio = Math.log1p(bucket.totalTokens) / Math.log1p(maxTokens);
  const height = bucket.totalTokens > 0 ? Math.max(14, Math.round(ratio * 100)) : 6;
  bar.className = 'activity-histogram-bar';
  bar.style.height = `${height}%`;

  if (!bucket.totalTokens) {
    bar.dataset.empty = 'true';
    bar.title = `${new Date(bucket.bucketStart).toLocaleTimeString()} · no activity`;
    bar.setAttribute(
      'aria-label',
      `${new Date(bucket.bucketStart).toLocaleTimeString()}, no token activity`
    );
    return bar;
  }

  const tooltipParts = bucket.segments.map(
    (segment) => `${segment.family}: ${segment.tokens.toLocaleString()} tok`
  );
  bar.title = `${new Date(bucket.bucketStart).toLocaleTimeString()} · ≈${bucket.totalTokens.toLocaleString()} text tokens\n${tooltipParts.join('\n')}`;
  bar.setAttribute(
    'aria-label',
    `${new Date(bucket.bucketStart).toLocaleTimeString()}, ${bucket.totalTokens.toLocaleString()} estimated text tokens`
  );
  bar.append(
    ...bucket.segments.map((segment) => createHistogramSegment(segment, bucket.totalTokens))
  );
  return bar;
}

function createHistogramSegment(
  segment: { family: string; tokens: number },
  totalTokens: number
): HTMLElement {
  const el = document.createElement('span');
  el.className = 'activity-histogram-segment';
  el.dataset.family = segment.family;
  el.style.height = `${(segment.tokens / totalTokens) * 100}%`;
  return el;
}

function getHistogramMethodFamily(method: string): string {
  if (method.startsWith('dom.')) {
    return 'dom';
  }
  if (method.startsWith('page.')) {
    return 'page';
  }
  if (method.startsWith('layout.')) {
    return 'layout';
  }
  if (method.startsWith('styles.')) {
    return 'style';
  }
  if (
    method.startsWith('input.') ||
    method.startsWith('navigation.') ||
    method.startsWith('viewport.')
  ) {
    return 'input';
  }
  if (method.startsWith('patch.')) {
    return 'patch';
  }
  if (
    method.startsWith('screenshot.') ||
    method.startsWith('cdp.') ||
    method.startsWith('performance.')
  ) {
    return 'capture';
  }
  return 'other';
}

function countRecentExpensiveRepeats(entries: ActionLogEntry[], index: number): number {
  const current = entries[index];
  if (!current || (!current.debuggerBacked && getEntryTextTokens(current) <= 1000)) {
    return 0;
  }

  let count = 0;
  for (let cursor = index + 1; cursor < Math.min(entries.length, index + 4); cursor += 1) {
    const candidate = entries[cursor];
    if (!candidate || candidate.method !== current.method) {
      break;
    }
    if (candidate.debuggerBacked || getEntryTextTokens(candidate) > 1000) {
      count += 1;
    }
  }
  return count;
}
const groups = ['All', 'Errors', 'Truncated', 'Sensitive'] as const;
type Group = (typeof groups)[number];
function inGroup(row: ActionLogEntry, group: Group) {
  if (group === 'Errors') return !row.ok;
  if (group === 'Truncated') return row.overBudget;
  if (group === 'Sensitive') return Boolean(row.sensitiveAccess);
  return true;
}

function bucketIndex(entry: ActionLogEntry, start: number): number {
  const offset = entry.at - start;
  if (!Number.isFinite(offset) || offset < 0 || offset > ACTIVITY_HISTOGRAM_WINDOW_MS) return -1;
  return Math.min(ACTIVITY_HISTOGRAM_BARS - 1, Math.floor(offset / ACTIVITY_HISTOGRAM_BUCKET_MS));
}
const sources = {
  local_storage: 'Local storage',
  session_storage: 'Session storage',
  response_body: 'Response body',
  indexeddb: 'IndexedDB record',
};
function details(
  row: ActionLogEntry,
  group: ActionLogEntry[],
  textTokens: number,
  imageTokens: number
) {
  const callers = new Set<string>();
  for (const item of group) {
    const caller = getActivityCaller(item.caller);
    if (!caller) continue;
    const name = [caller.name, caller.version].filter(Boolean).join(' ');
    callers.add([name, getActivitySourceTag(item.source, item.mcpEra)].filter(Boolean).join(' · '));
  }
  const bytes = group.reduce((sum, item) => sum + item.responseBytes, 0);
  const transport = group.reduce((sum, item) => sum + item.approxTokens, 0);
  const block = document.createElement('div');
  block.className = 'inspect';
  block.hidden = true;
  const fields = document.createElement('dl');
  for (const [name, glyph, value] of [
    ['Error', 'error', row.ok ? '' : row.summary],
    ['Page', 'link', row.url],
    ['Caller', 'caller', [...callers].join(', ')],
    [
      'Image',
      'screenshot',
      [
        row.imageBytes ? `${row.imageBytes.toLocaleString()} bytes` : '',
        imageTokens ? `≈${imageTokens.toLocaleString()} image tokens` : '',
      ]
        .filter(Boolean)
        .join(' · '),
    ],
    [
      'Read',
      'sensitive',
      row.sensitiveAccess ? `${sources[row.sensitiveAccess.source]} · value omitted` : '',
    ],
    ['Hint', 'help', row.continuationHint],
    [
      'Text',
      'usage',
      textTokens
        ? `≈${textTokens.toLocaleString()} text tokens (o200k_base)`
        : canReportEstimates(row.method)
          ? 'Text estimate unavailable'
          : 'Excluded for privacy',
    ],
    [
      'Size',
      'size',
      bytes
        ? `Transport: ${bytes.toLocaleString()} bytes · ≈${transport.toLocaleString()} budget units`
        : 'Size unavailable',
    ],
  ] as const) {
    if (!value) continue;
    const term = document.createElement('dt'),
      text = document.createElement('dd');
    const caption = document.createElement('span');
    caption.className = 'visually-hidden';
    caption.textContent = name;
    term.title = name;
    term.append(icon(glyph), caption);
    if (name === 'Page') text.append(pageAddress(value));
    else text.textContent = value;
    if (name === 'Size') text.append(copySummaryButton(row, textTokens, imageTokens));
    fields.append(term, text);
  }
  block.append(fields);
  return block;
}

function copySummaryButton(
  row: ActionLogEntry,
  textTokens: number,
  imageTokens: number
): HTMLButtonElement {
  const copy = document.createElement('button');
  copy.className = 'copy-summary';
  copy.type = 'button';

  const label = document.createElement('span');
  label.textContent = 'Copy summary';
  copy.append(icon('copy'), label);
  copy.addEventListener('click', async () => {
    try {
      const text = textTokens ? `${textTokens} estimated text tokens` : 'text estimate unavailable';
      const image = imageTokens ? `, ${imageTokens} estimated image tokens` : '';
      await navigator.clipboard.writeText(`${row.method}: ${row.summary} (${text}${image})`);
      label.textContent = 'Copied';
    } catch {
      label.textContent = 'Copy unavailable';
    }
    setTimeout(() => {
      label.textContent = 'Copy summary';
    }, 1400);
  });
  return copy;
}

export function createPanelActivity(
  showExamples: () => void,
  clearHistory: (tabId: number, throughId: string) => void
) {
  const panel = document.querySelector('main')!;
  const log = document.getElementById('action-log')!;
  const chart = document.getElementById('activity-histogram')!;
  const bars = document.getElementById('activity-histogram-bars')!;
  const range = document.getElementById('activity-histogram-range')!;
  const total = document.getElementById('activity-summary-tokens')!;
  const coverage = document.getElementById('activity-estimate-coverage')!;
  const clear = document.querySelector<HTMLButtonElement>('#activity-clear')!;
  const bins = document.querySelector<HTMLInputElement>('#interval')!;
  const filters = document.querySelector<HTMLElement>('.filters')!;
  const activityCount = document.getElementById('activity-count')!;
  const noMatch = document.querySelector<HTMLButtonElement>('.no-match')!;
  const readout = document.querySelector<HTMLButtonElement>('.readout')!;
  chart.querySelector('.activity-histogram-label')!.prepend(icon('usage'));
  const last = ACTIVITY_HISTOGRAM_BARS - 1;
  bins.max = String(last);
  bins.value = bins.max;
  let snapshot: UiSnapshot | undefined;
  let entries: ActionLogEntry[] = [];
  let histogram = buildActivityHistogram(entries);
  let selectedAt: number | null = null;
  let hovered = -1;
  let group: Group = 'All';
  let hiddenCount = 0;
  let justCleared = false;
  const expanded = new Set<string>();
  const rows = new Map<HTMLElement, ActionLogEntry[]>();
  let entering = new Map<string, number>();
  function bucket(row: ActionLogEntry) {
    return bucketIndex(row, histogram.startAt);
  }
  function matches(row: ActionLogEntry) {
    return (
      inGroup(row, group) &&
      (selectedAt === null || histogram.buckets[bucket(row)]?.bucketStart === selectedAt)
    );
  }
  function describe(index: number) {
    const bin = histogram.buckets[index];
    const time = new Date(bin.bucketStart).toLocaleTimeString();
    const count = entries.filter((item) => bucket(item) === index).length;
    return `${time} · ${count} ${count === 1 ? 'call' : 'calls'} · ≈${bin.totalTokens.toLocaleString()} tok`;
  }
  function highlight(index: number) {
    hovered = index;
    const bin =
      index < 0 ? histogram.buckets.findIndex((b) => b.bucketStart === selectedAt) : index;
    [...bars.children].forEach((bar, i) => bar.classList.toggle('aim', bin === i));
    bins.setAttribute('aria-valuetext', describe(Number(bins.value)));
    readout.hidden = bin < 0;
    if (bin >= 0)
      readout.textContent = `${describe(bin)}  ${selectedAt === histogram.buckets[bin].bucketStart ? '×' : '↵'}`;
    for (const [card, items] of rows)
      card.classList.toggle('lit', bin >= 0 && items.some((item) => bucket(item) === bin));
  }
  function choose(index: number) {
    if (index < 0) return;
    bins.value = String(index);
    const start = histogram.buckets[index].bucketStart;
    selectedAt = selectedAt === start ? null : start;
    refresh();
    log.scrollTop = 0;
  }
  function pointerIndex(event: MouseEvent) {
    return Math.min(
      last,
      Math.max(0, Math.floor((event.offsetX / bins.clientWidth) * ACTIVITY_HISTOGRAM_BARS))
    );
  }
  bins.addEventListener('input', () => highlight(Number(bins.value)));
  bins.addEventListener('pointermove', (event) => highlight(pointerIndex(event)));
  bins.addEventListener('pointerleave', () => highlight(-1));
  bins.addEventListener('focus', () => highlight(Number(bins.value)));
  bins.addEventListener('blur', () => highlight(-1));
  bins.addEventListener('click', (event) =>
    choose(event.detail ? pointerIndex(event) : Number(bins.value))
  );
  bins.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      choose(Number(bins.value));
    }
    if (event.key === 'Escape') {
      event.stopPropagation();
      selectedAt = null;
      refresh();
    }
  });
  readout.addEventListener('click', () => {
    selectedAt = null;
    refresh();
    bins.focus();
  });
  noMatch.addEventListener('click', () => {
    group = 'All';
    selectedAt = null;
    refresh();
    (filters.hidden ? bins : chips[0]).focus();
  });
  const chips = groups.map((name) => {
    const button = document.createElement('button');
    button.addEventListener('click', () => {
      group = group === name ? 'All' : name;
      hiddenCount = 0;
      if (name === 'All') selectedAt = null;
      refresh();
      if (filters.hidden) bins.focus();
      log.scrollTop = 0;
    });
    filters.append(button);
    return button;
  });
  function createCard(visible: ActionLogEntry[], index: number, count: number) {
    const item = renderActionLogEntry(visible[index], visible, index, count);
    const button = item.querySelector('button')!;
    const info = item.querySelector<HTMLElement>('.inspect')!;
    const id = visible[index].id;
    function toggle(show: boolean) {
      info.hidden = !show;
      button.setAttribute('aria-expanded', String(show));
      if (show) expanded.add(id);
      else expanded.delete(id);
    }
    toggle(expanded.has(id));
    button.addEventListener('click', () => {
      toggle(Boolean(info.hidden));
      if (!info.hidden) item.scrollIntoView?.({ block: 'nearest' });
    });
    item.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !info.hidden) {
        event.stopPropagation();
        toggle(false);
        button.focus();
      }
    });
    rows.set(item, visible.slice(index, index + count));
    return item;
  }
  function revealRows(addedVisible: number, animate: boolean, scroll: number) {
    // State sync rebuilds the cards, even partway through an entrance.
    const previous = entering;
    entering = new Map();
    const now = performance.now();
    const arrivals: { card: HTMLElement; height: number; delay: number }[] = [];
    let offset = scroll;
    for (const [card, items] of rows) {
      // A ping merged into an existing group doesn't push older rows down.
      addedVisible -= items.length;
      const isNew = addedVisible >= 0;
      if (scroll > 0) {
        if (!isNew) break;
        // The top border moves to the new first card, so it adds no height.
        offset += card.clientHeight;
      } else if (animate) {
        const id = items[items.length - 1].id;
        const start = isNew ? now : previous.get(id);
        if (start === undefined || now - start >= ROW_ENTRY_MS) continue;
        entering.set(id, start);
        arrivals.push({ card, height: card.offsetHeight, delay: start - now });
      }
    }
    log.scrollTop = offset;
    for (const { card, height, delay } of arrivals) {
      card.animate?.(
        [
          { height: '0px', opacity: 0, transform: 'translateY(-6px)' },
          { height: `${height}px`, opacity: 1, transform: 'none' },
        ],
        { duration: ROW_ENTRY_MS, delay, easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)' }
      );
    }
  }
  function refresh(addedVisible = 0, animate = false) {
    if (!snapshot) return;
    const visible = entries.filter(matches);
    clear.hidden = clear.disabled = !entries.length || !snapshot.currentTab;
    groups.forEach((key, i) => {
      const n = entries.filter((e) => inGroup(e, key)).length;
      chips[i].hidden = n === 0 && group !== key;
      chips[i].textContent = `${key} ${n}`;
      chips[i].setAttribute(
        'aria-pressed',
        String(group === key && !(i === 0 && selectedAt !== null))
      );
    });
    const showCount = selectedAt === null && chips.slice(1).every((chip) => chip.hidden);
    filters.hidden = !entries.length || showCount;
    activityCount.hidden = !entries.length || !showCount;
    activityCount.textContent = `(${entries.length})`;
    noMatch.hidden = !!visible.length || !entries.length;
    log.hidden = !noMatch.hidden;
    if (group === 'All' && selectedAt === null) hiddenCount = 0;
    if (hiddenCount) chips[0].textContent = `+${hiddenCount} hidden`;
    const scroll = log.scrollTop;
    const focused = document.activeElement?.closest('.activity-card');
    const focusedId = focused?.querySelector('button')?.dataset.id;
    const focusedButton = document.activeElement?.closest('button');
    rows.clear();
    const children: HTMLElement[] = [];
    for (let i = 0; i < visible.length;) {
      const count = pingCount(visible, i);
      children.push(createCard(visible, i, count));
      i += count;
    }
    log.replaceChildren(...children);
    if (!entries.length) empty(snapshot);
    revealRows(addedVisible, animate, scroll);
    if (focusedId) {
      const card = children.find((item) => item.querySelector('button')?.dataset.id === focusedId);
      const target = focusedButton?.classList.contains('page-address')
        ? '.page-address'
        : focusedButton?.classList.contains('copy-summary')
          ? '.copy-summary'
          : '.call';
      card?.querySelector<HTMLButtonElement>(target)?.focus({ preventScroll: true });
    }
    highlight(-1);
  }
  function empty(state: UiSnapshot) {
    const other = state.agentTabs?.filter((item) => item.tabId !== state.currentTab?.tabId) ?? [];
    const count = other.reduce((n, item) => n + (item.actionCount ?? 0), 0);
    const disabled = !state.currentTab?.enabled;
    const restricted = state.currentTab?.restricted;
    const quiet = document.createElement('div');
    quiet.className = 'quiet';
    const label = document.createElement('b');
    const message = document.createElement('p');
    quiet.append(icon(restricted ? 'switch' : 'pulse'), label, message);
    log.append(quiet);
    if (restricted) {
      label.textContent = 'Switch to a regular website';
      message.textContent = 'Browser Bridge can’t inspect or interact with this page.';
      return;
    }
    if (justCleared) {
      label.textContent = 'No history';
      message.remove();
      return;
    }
    label.textContent = count
      ? 'Activity is in other tabs'
      : disabled
        ? 'Window access is off'
        : 'No history';
    message.textContent = count
      ? `${count} ${count === 1 ? 'action' : 'actions'} across ${other.length} other ${other.length === 1 ? 'tab' : 'tabs'}. Switch tabs to see those requests.`
      : disabled
        ? 'Enable access above when you want to use this window.'
        : 'Run a request in your coding agent to see it here.';
    if (disabled) return;
    const button = document.createElement('button');
    button.textContent = count ? 'Show active tabs' : 'Browse prompt examples';
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      if (count) {
        const tabs = document.querySelector<HTMLDetailsElement>('#agent-tab-row')!;
        tabs.open = true;
        tabs.querySelector('summary')?.focus();
      } else showExamples();
    });
    quiet.append(button);
  }
  clear.addEventListener('click', () => {
    if (!snapshot?.currentTab || !entries.length) return;
    clearHistory(snapshot.currentTab.tabId, entries[0].id);
    justCleared = true;
    group = 'All';
    selectedAt = null;
    hiddenCount = 0;
    log.scrollTop = 0;
  });
  function updateChart() {
    histogram = buildActivityHistogram(entries);
    renderActivityHistogram(histogram, chart, bars, range);
    if (selectedAt !== null) {
      const index = histogram.buckets.findIndex((bin) => bin.bucketStart === selectedAt);
      if (index < 0 || chart.hidden) selectedAt = null;
      else bins.value = String(index);
    }
  }
  const timer = setInterval(() => {
    if (!entries.length) return;
    const previous = selectedAt;
    updateChart();
    if (previous !== selectedAt) refresh();
    else highlight(hovered);
  }, ACTIVITY_HISTOGRAM_TICK_MS);
  function render(state: UiSnapshot) {
    const changed = !snapshot || snapshot.currentTab?.tabId !== state.currentTab?.tabId;
    const previous = snapshot?.actionLog[0];
    snapshot = state;
    if (changed || state.actionLog.length) justCleared = false;
    if (changed || !state.actionLog.length) {
      selectedAt = null;
      group = 'All';
      expanded.clear();
      hiddenCount = 0;
      bins.value = bins.max;
      log.scrollTop = 0;
    }
    entries = state.actionLog;
    for (const id of expanded) if (!entries.some((row) => row.id === id)) expanded.delete(id);
    renderActivitySummary(total, coverage, entries);
    updateChart();
    const added = changed
      ? 0
      : previous
        ? state.actionLog.findIndex((row) => row.id === previous.id)
        : state.actionLog.length;
    const addedVisible = added > 0 ? entries.slice(0, added).filter(matches).length : 0;
    if (added > 0) hiddenCount += added - addedVisible;
    const animate =
      !changed &&
      !state.currentTab?.restricted &&
      window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches;
    refresh(addedVisible, animate);
    if (added > 0 && animate) {
      panel
        .querySelector('.packet')
        ?.animate?.([{ transform: 'translateX(-40px)' }, { transform: 'translateX(680px)' }], {
          duration: 900,
          easing: 'linear',
        });
      if (addedVisible > 0)
        log.firstElementChild?.animate?.(
          [
            { transform: 'scaleX(0)', opacity: 1 },
            { transform: 'scaleX(1)', opacity: 1, offset: 0.35 },
            { transform: 'scaleX(1)', opacity: 0 },
          ],
          { pseudoElement: '::before', duration: 900, easing: 'ease-out' }
        );
    }
  }
  return {
    render,
    dispose() {
      clearInterval(timer);
    },
  };
}
