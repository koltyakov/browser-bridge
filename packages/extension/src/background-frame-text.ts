type TextResult = Record<string, unknown>;

export type FramePageText = { frameId: number; result: TextResult };

/** Text of one read without the ellipsis that marks a cut. */
function readText(result: TextResult): string {
  const value = typeof result.value === 'string' ? result.value : '';
  return result.truncated === true ? value.replace(/…$/u, '') : value;
}

function fullLength(result: TextResult): number {
  const length = Number(result.length);
  return Number.isFinite(length) && length > 0 ? length : readText(result).length;
}

/** One window of the top document's text followed by each frame's text under a
`[frame N]` header. Every page of the merged text uses the same positions, so
`nextOffset` always continues exactly where the window ended.

Child results were read from their start. A window beyond that first read asks
the frame again, because one read cannot cover a large document. */
export async function mergePageText({
  top,
  children,
  offset,
  budget,
  incompleteFrames,
  readFrame,
}: {
  /** The top document's own window at `offset`. */
  top: TextResult;
  children: FramePageText[];
  offset: number;
  budget: number;
  incompleteFrames: number[];
  readFrame: (frameId: number, offset: number, length: number) => Promise<TextResult | null>;
}): Promise<TextResult> {
  const incomplete = new Set(incompleteFrames);
  let total = fullLength(top);
  const sections = children.flatMap(({ frameId, result }) => {
    const length = fullLength(result);
    if (!length) return [];
    const header = `${total ? '\n' : ''}[frame ${frameId}]\n`;
    const start = total;
    const bodyStart = start + header.length;
    total = bodyStart + length;
    return [{ frameId, header, start, bodyStart, length, end: total, text: readText(result) }];
  });
  const finish = (value: string, end: number, nextOffset: number): TextResult => {
    const rest = { ...top };
    delete rest.nextOffset;
    delete rest.offset;
    return {
      ...rest,
      value,
      length: total,
      ...(offset ? { offset } : {}),
      omitted: Math.max(0, total - end),
      truncated: incomplete.size > 0 || nextOffset < total,
      ...(nextOffset < total ? { nextOffset } : {}),
      frames: children.length,
      ...(incomplete.size ? { incompleteFrames: [...incomplete] } : {}),
    };
  };

  const topText = readText(top);
  if (top.truncated === true) {
    // The top document alone fills this window and keeps its own cut marker.
    const value = String(top.value ?? '');
    return finish(value, offset + value.length, offset + Math.max(1, topText.length));
  }

  const limit = offset + budget;
  let value = topText;
  let cursor = offset + topText.length;
  for (const section of sections) {
    if (cursor >= limit) break;
    if (section.end <= cursor) continue;
    if (cursor < section.bodyStart) {
      const header = section.header.slice(cursor - section.start, limit - section.start);
      value += header;
      cursor += header.length;
      if (cursor >= limit) break;
    }
    const from = cursor - section.bodyStart;
    const to = Math.min(section.length, limit - section.bodyStart);
    let body = section.text.slice(from, to);
    if (body.length < to - from) {
      const missing = to - from - body.length;
      const more = await readFrame(section.frameId, from + body.length, missing);
      if (more) body += readText(more).slice(0, missing);
    }
    value += body;
    cursor += body.length;
    if (body.length < to - from) {
      // The frame stopped answering or its text shrank. Report the gap and
      // move past it, so a caller that follows nextOffset still finishes.
      incomplete.add(section.frameId);
      cursor = section.end;
    }
  }
  return finish(value, cursor, cursor);
}
