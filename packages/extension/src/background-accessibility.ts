export type SimplifiedAXNode = {
  nodeId: string;
  role: string;
  name: string;
  description: string;
  value: string;
  focused: boolean;
  required: boolean;
  checked: string | null;
  disabled: boolean;
  interactive: boolean;
  semanticInteractive: boolean;
  focusable: boolean;
  focusableAndEnabled: boolean;
  ignored: boolean;
  childIds: string[];
};

/** Wire form of an AX node: empty strings, false flags, and a null checked
state are omitted, so absence means the default. */
export type AXWireNode = Pick<SimplifiedAXNode, 'nodeId' | 'role' | 'childIds'> &
  Partial<Omit<SimplifiedAXNode, 'nodeId' | 'role' | 'childIds'>>;

const SEMANTIC_INTERACTIVE_ROLES = new Set([
  'button',
  'checkbox',
  'combobox',
  'gridcell',
  'grid',
  'link',
  'listbox',
  'menu',
  'menubar',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'option',
  'radio',
  'radiogroup',
  'scrollbar',
  'searchbox',
  'slider',
  'spinbutton',
  'switch',
  'tab',
  'tablist',
  'textbox',
  'treeitem',
  'tree',
  'treegrid',
]);

const ROOT_ROLES = new Set(['rootwebarea', 'webarea', 'document', 'application']);
const DECORATIVE_ROLES = new Set(['none', 'presentation']);
// Layout text fragments only repeat their StaticText parent's name.
const TEXT_FRAGMENT_ROLES = new Set(['inlinetextbox', 'linebreak']);

/** Parse a real CDP AXNode. Dynamic states are represented in `properties`, not
as top-level fields. The top-level fallback keeps synthetic older fixtures
readable without changing real-browser behavior. */
export function simplifyAXNode(node: Record<string, unknown>): SimplifiedAXNode {
  const role = axString(node.role);
  const semanticInteractive = isSemanticInteractive(role);
  const focusable = axBoolean(getAXProperty(node, 'focusable'));
  const disabled = axBoolean(getAXProperty(node, 'disabled'));
  const ignored = node.ignored === true;
  return {
    nodeId: String(node.nodeId ?? ''),
    role,
    name: axString(node.name),
    description: axString(node.description),
    value: axString(node.value),
    focused: axBoolean(getAXProperty(node, 'focused')),
    required: axBoolean(getAXProperty(node, 'required')),
    checked: axTristate(getAXProperty(node, 'checked')),
    disabled,
    interactive: semanticInteractive || focusable,
    semanticInteractive,
    focusable,
    focusableAndEnabled: focusable && !disabled && !ignored,
    ignored,
    childIds: Array.isArray(node.childIds) ? node.childIds.map(String) : [],
  };
}

/** Filter before applying maxNodes, then reconnect retained nodes to their
nearest retained ancestor. No backend IDs are converted into page refs. */
export function buildAccessibilityTree(
  rawNodes: Array<Record<string, unknown>>,
  options: { compact: boolean; interactiveOnly: boolean; maxNodes: number }
): {
  nodes: AXWireNode[];
  filteredCount: number;
  rawCount: number;
  rootIds: string[];
  truncated: boolean;
  omitted: number;
  missingChildCount: number;
} {
  const simplified = inDocumentOrder(
    rawNodes.map(simplifyAXNode).filter((node) => node.nodeId !== '')
  );
  const byId = new Map(simplified.map((node) => [node.nodeId, node]));
  const parentById = new Map<string, string>();
  let missingChildCount = 0;
  for (const node of simplified) {
    for (const childId of node.childIds) {
      if (!byId.has(childId)) {
        missingChildCount += 1;
      } else if (!parentById.has(childId)) {
        parentById.set(childId, node.nodeId);
      }
    }
  }

  const kept = simplified.filter((node) => {
    if (options.interactiveOnly) return node.semanticInteractive && !node.ignored;
    if (!options.compact) return true;
    const parentId = parentById.get(node.nodeId);
    return (
      isMeaningfulCompactNode(node) &&
      !repeatsParentText(node, parentId ? byId.get(parentId) : undefined)
    );
  });
  const limited = kept.slice(0, options.maxNodes);
  const includedIds = new Set(limited.map((node) => node.nodeId));
  const childrenByParent = new Map();

  const rootIds: string[] = [];

  for (const node of limited) {
    let parentId = parentById.get(node.nodeId);
    const visited = new Set();
    while (parentId && !includedIds.has(parentId) && !visited.has(parentId)) {
      visited.add(parentId);
      parentId = parentById.get(parentId);
    }
    if (!parentId || !includedIds.has(parentId)) {
      rootIds.push(node.nodeId);
      continue;
    }
    const children = childrenByParent.get(parentId) ?? [];
    children.push(node.nodeId);
    childrenByParent.set(parentId, children);
  }

  const nodes = limited.map((node) =>
    toWireAXNode({ ...node, childIds: childrenByParent.get(node.nodeId) ?? [] })
  );
  return {
    nodes,
    filteredCount: kept.length,
    rawCount: rawNodes.length,
    rootIds,
    truncated: kept.length > limited.length,
    omitted: Math.max(0, kept.length - limited.length),
    missingChildCount,
  };
}

/** CDP lists full trees level by level. Walk each root depth-first so siblings
keep page order and maxNodes keeps the top of the page rather than one shallow
slice of all of it. Nodes no root reaches keep their CDP order at the end. */
function inDocumentOrder(nodes: SimplifiedAXNode[]): SimplifiedAXNode[] {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const childIds = new Set(nodes.flatMap((node) => node.childIds));
  const ordered: SimplifiedAXNode[] = [];
  const visited = new Set<string>();
  for (const root of nodes) {
    if (childIds.has(root.nodeId)) continue;
    const stack = [root.nodeId];
    for (let nodeId = stack.pop(); nodeId !== undefined; nodeId = stack.pop()) {
      const node = byId.get(nodeId);
      if (!node || visited.has(nodeId)) continue;
      visited.add(nodeId);
      ordered.push(node);
      for (const childId of [...node.childIds].reverse()) stack.push(childId);
    }
  }
  for (const node of nodes) {
    if (!visited.has(node.nodeId)) ordered.push(node);
  }
  return ordered;
}

/** Remove unrelated relatives from a partial AX response while retaining the
selected subtree and its coherent ancestor chain. */
export function scopeAccessibilityNodes(
  rawNodes: Array<Record<string, unknown>>,
  backendNodeId: number,
  maxDepth: number
): Array<Record<string, unknown>> {
  const byId = new Map(rawNodes.map((node) => [String(node.nodeId ?? ''), node]));
  const parentById = new Map();
  for (const node of rawNodes) {
    const parentId = String(node.nodeId ?? '');
    for (const childId of Array.isArray(node.childIds) ? node.childIds.map(String) : []) {
      if (!parentById.has(childId)) parentById.set(childId, parentId);
    }
  }
  const target = rawNodes.find((node) => Number(node.backendDOMNodeId) === backendNodeId);
  if (!target) return [];
  const targetId = String(target.nodeId ?? '');
  const included = new Set([targetId]);
  let frontier = [targetId];
  for (let depth = 0; depth < maxDepth && frontier.length > 0; depth += 1) {
    const next = [];
    for (const nodeId of frontier) {
      const node = byId.get(nodeId);
      for (const childId of Array.isArray(node?.childIds) ? node.childIds.map(String) : []) {
        if (byId.has(childId) && !included.has(childId)) {
          included.add(childId);
          next.push(childId);
        }
      }
    }
    frontier = next;
  }
  let ancestorId = parentById.get(targetId);
  const visited = new Set();
  while (ancestorId && !visited.has(ancestorId)) {
    visited.add(ancestorId);
    included.add(ancestorId);
    ancestorId = parentById.get(ancestorId);
  }
  return rawNodes.filter((node) => included.has(String(node.nodeId ?? '')));
}

/** Most AX nodes carry only a role and topology; serializing every default
flag roughly quadrupled transport size for real pages. */
function toWireAXNode(node: SimplifiedAXNode): AXWireNode {
  const wire: AXWireNode = { nodeId: node.nodeId, role: node.role, childIds: node.childIds };
  for (const key of ['name', 'description', 'value'] as const) {
    if (node[key]) wire[key] = node[key];
  }
  if (node.checked !== null) wire.checked = node.checked;
  for (const key of [
    'focused',
    'required',
    'disabled',
    'interactive',
    'semanticInteractive',
    'focusable',
    'focusableAndEnabled',
    'ignored',
  ] as const) {
    if (node[key]) wire[key] = true;
  }
  return wire;
}

function isMeaningfulCompactNode(node: SimplifiedAXNode) {
  if (node.ignored || DECORATIVE_ROLES.has(normalizeRole(node.role))) return false;
  if (node.semanticInteractive || ROOT_ROLES.has(normalizeRole(node.role))) return true;
  return Boolean(readableText(node.name) || node.description || node.value);
}

// Icon fonts name controls with private-use glyphs, which read as nothing.
const PRIVATE_USE_CHARACTERS = /[\uE000-\uF8FF\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/gu;

function readableText(text: string) {
  return text.replace(PRIVATE_USE_CHARACTERS, '').trim();
}

/** Drop text leaves whose content the parent already names, such as the
StaticText under a heading or link with the same accessible name. */
function repeatsParentText(node: SimplifiedAXNode, parent: SimplifiedAXNode | undefined) {
  const role = normalizeRole(node.role);
  if (TEXT_FRAGMENT_ROLES.has(role)) return true;
  return role === 'statictext' && parent !== undefined && parent.name === node.name;
}

function isSemanticInteractive(role: string) {
  return SEMANTIC_INTERACTIVE_ROLES.has(normalizeRole(role));
}

function normalizeRole(role: string) {
  return role.toLowerCase().replace(/[^a-z]/gu, '');
}

function getAXProperty(node: Record<string, unknown>, name: string): unknown {
  if (Array.isArray(node.properties)) {
    const property = node.properties.find(
      (candidate) =>
        candidate &&
        typeof candidate === 'object' &&
        (candidate as { name?: unknown }).name === name
    );
    if (property && typeof property === 'object') {
      return (property as { value?: unknown }).value;
    }
  }
  return node[name];
}

function unwrapAXValue(value: unknown): unknown {
  return value && typeof value === 'object' && 'value' in value
    ? (value as { value?: unknown }).value
    : value;
}

function axString(value: unknown) {
  const unwrapped = unwrapAXValue(value);
  if (typeof unwrapped === 'string') return unwrapped;
  if (typeof unwrapped === 'number' || typeof unwrapped === 'boolean') return String(unwrapped);
  return '';
}

function axBoolean(value: unknown) {
  return unwrapAXValue(value) === true;
}

function axTristate(value: unknown): string | null {
  const unwrapped = unwrapAXValue(value);
  if (unwrapped === true || unwrapped === 'true') return 'true';
  if (unwrapped === false || unwrapped === 'false') return 'false';
  return unwrapped === 'mixed' ? 'mixed' : null;
}

/** Render a filtered AX tree as compact indented `- role "name"` lines. AX
nodes have no page refs; use `source: "dom"` for an actionable outline. */
export function formatAccessibilityOutline(nodes: Array<AXWireNode>, rootIds: string[]): string {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));

  const lines: string[] = [];
  const visited = new Set();

  const visit = (nodeId: string, depth: number) => {
    const node = byId.get(nodeId);
    if (!node || visited.has(nodeId)) return;
    visited.add(nodeId);

    const states: string[] = [];
    if (node.disabled) states.push('disabled');
    if (node.checked === 'true') states.push('checked');
    else if (node.checked === 'mixed') states.push('mixed');
    if (node.focused) states.push('focused');
    if (node.required) states.push('required');
    if (node.value) states.push(`value=${JSON.stringify(node.value.slice(0, 40))}`);
    const label = readableText(node.name ?? '');
    const name = label ? ` ${JSON.stringify(label.slice(0, 80))}` : '';
    lines.push(
      `${'  '.repeat(Math.min(depth, 12))}- ${node.role || 'generic'}${name}${states.length ? ` ${states.join(' ')}` : ''}`
    );
    for (const childId of node.childIds) visit(childId, depth + 1);
  };
  for (const rootId of rootIds) visit(rootId, 0);
  return lines.join('\n');
}

export type AXCommand = (method: string, params: Record<string, unknown>) => Promise<unknown>;

/** Whether a node survives buildAccessibilityTree's filter. */
function isKeptAXNode(
  node: SimplifiedAXNode,
  parent: SimplifiedAXNode | undefined,
  options: { compact: boolean; interactiveOnly: boolean }
): boolean {
  if (options.interactiveOnly) return node.semanticInteractive && !node.ignored;
  if (!options.compact) return true;
  return isMeaningfulCompactNode(node) && !repeatsParentText(node, parent);
}

/** Fetch the top of the accessibility tree in document order, one child list at
a time, and stop once maxNodes retained nodes plus one lookahead are known.
`Accessibility.getFullAXTree` serializes every node of the page even when only a
few are returned, which takes seconds on pages with tens of thousands of nodes. */
export async function fetchBoundedAXNodes(
  send: AXCommand,
  options: {
    compact: boolean;
    interactiveOnly: boolean;
    maxNodes: number;
    maxDepth: number;
    timeBudgetMs?: number;
  },
  scope?: { partial: Array<Record<string, unknown>>; backendNodeId: number }
): Promise<{
  nodes: Array<Record<string, unknown>>;
  complete: boolean;
  depthLimited: boolean;
  stopReason: 'maxNodes' | 'timeBudget' | null;
}> {
  // For a selector, keep the ancestor chain for the result but start the
  // depth budget at the target. Never expand an ancestor's other children.
  const chain = scope ? scopeAccessibilityNodes(scope.partial, scope.backendNodeId, 0) : [];
  const rootRaw = scope
    ? chain.find((node) => Number(node.backendDOMNodeId) === scope.backendNodeId)
    : ((await send('Accessibility.getRootAXNode', {})) as { node?: Record<string, unknown> })?.node;
  if (!rootRaw) return { nodes: [], complete: true, depthLimited: false, stopReason: null };
  const nodes = scope ? chain : [rootRaw];
  const root = simplifyAXNode(rootRaw);
  const byId = new Map([[root.nodeId, root]]);
  // Raw children stay unparsed until visited: one wide container can hold
  // thousands of rows, and only the first few reach the result.
  const pendingRaw = new Map<string, Record<string, unknown>>();
  const parentById = new Map<string, string>();
  const stack: Array<{ nodeId: string; depth: number }> = [{ nodeId: root.nodeId, depth: 0 }];
  const deadline = Date.now() + (options.timeBudgetMs ?? 2_000);
  let kept = 0;
  if (scope) {
    for (const raw of chain) {
      if (raw === rootRaw) continue;
      const ancestor = simplifyAXNode(raw);
      byId.set(ancestor.nodeId, ancestor);
      for (const id of ancestor.childIds) parentById.set(id, ancestor.nodeId);
    }
    for (const ancestor of byId.values()) {
      if (ancestor === root) continue;
      const parentId = parentById.get(ancestor.nodeId);
      if (isKeptAXNode(ancestor, parentId ? byId.get(parentId) : undefined, options)) kept += 1;
    }
    // getPartialAXTree can already include the target's immediate children.
    for (const raw of scope.partial) {
      const id = String(raw.nodeId ?? '');
      if (id && !byId.has(id)) pendingRaw.set(id, raw);
    }
  }
  let depthLimited = false;
  while (stack.length) {
    if (Date.now() > deadline)
      return { nodes, complete: false, depthLimited, stopReason: 'timeBudget' };
    const { nodeId, depth } = stack.pop() as { nodeId: string; depth: number };
    let node = byId.get(nodeId);
    if (!node) {
      const raw = pendingRaw.get(nodeId);
      if (!raw) continue;
      pendingRaw.delete(nodeId);
      node = simplifyAXNode(raw);
      byId.set(nodeId, node);
      nodes.push(raw);
    }
    const parentId = parentById.get(nodeId);
    if (isKeptAXNode(node, parentId ? byId.get(parentId) : undefined, options)) kept += 1;
    if (kept > options.maxNodes)
      return { nodes, complete: false, depthLimited, stopReason: 'maxNodes' };
    if (!node.childIds.length) continue;
    // Depth counts raw AX edges, including ignored nodes, before filtering.
    if (depth >= options.maxDepth) {
      depthLimited = true;
      continue;
    }
    // Chrome answers for ignored children with their descendants as well, so
    // a later visit may already have its children without another request.
    if (!node.childIds.every((childId) => byId.has(childId) || pendingRaw.has(childId))) {
      const children = (
        (await send('Accessibility.getChildAXNodes', { id: nodeId })) as {
          nodes?: Array<Record<string, unknown>>;
        }
      )?.nodes;
      if (Date.now() > deadline)
        return { nodes, complete: false, depthLimited, stopReason: 'timeBudget' };
      for (const raw of Array.isArray(children) ? children : []) {
        const childId = raw.nodeId == null ? '' : String(raw.nodeId);
        if (!childId || byId.has(childId) || pendingRaw.has(childId)) continue;
        pendingRaw.set(childId, raw);
      }
    }
    // Visit children in page order: the stack pops the last push first.
    for (let index = node.childIds.length - 1; index >= 0; index -= 1) {
      const childId = node.childIds[index];
      if (pendingRaw.has(childId)) {
        parentById.set(childId, nodeId);
        stack.push({ nodeId: childId, depth: depth + 1 });
      }
    }
  }
  return { nodes, complete: true, depthLimited, stopReason: null };
}
