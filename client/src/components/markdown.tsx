import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { CheckIcon, CopyIcon } from './icons';

// Small markdown renderer for copilot answers. It builds React elements
// only, so model output can never inject markup. The subset covers what
// models actually emit in chat: emphasis, inline code, fenced code,
// headings, lists (incl. task items and one nesting level), links, bare
// URLs, blockquotes, rules, and simple tables. Anything unrecognized or
// not yet closed while streaming falls back to literal text, so a partial
// answer never loses characters or breaks the layout.

export function MarkdownText({ text }: { text: string }) {
  return <div className="chat-text chat-markdown">{renderBlocks(text)}</div>;
}

export function CopyButton({
  text,
  label = 'Copy',
  className = '',
}: {
  text: string;
  label?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Clipboard API needs a secure context; fall back for plain HTTP.
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      try {
        document.execCommand('copy');
      } catch {
        // Nothing else to try; leave the button state unchanged.
        document.body.removeChild(area);
        return;
      }
      document.body.removeChild(area);
    }
    setCopied(true);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopied(false), 1600);
  }

  return (
    <button
      type="button"
      className={`copy-button ${className}`}
      onClick={() => void copy()}
      aria-label={copied ? 'Copied' : label}
    >
      {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
      {copied ? 'Copied' : label}
    </button>
  );
}

// --- Block level -----------------------------------------------------------

const FENCE_RE = /^\s{0,3}(```|~~~)([^`]*)$/;
const HEADING_RE = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE_RE = /^\s{0,3}(-{3,}|\*{3,}|_{3,})\s*$/;
const QUOTE_RE = /^\s{0,3}>\s?(.*)$/;
const ITEM_RE = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;

interface ListItem {
  indent: number;
  ordered: boolean;
  number: number;
  text: string;
  children: ListItem[];
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) return false;
  return /^\|?[\s:|-]+\|?$/.test(trimmed);
}

function splitTableRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1);
  return row.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, '|'));
}

function startsBlock(lines: string[], index: number): boolean {
  const line = lines[index];
  if (FENCE_RE.test(line) || HEADING_RE.test(line) || RULE_RE.test(line)) return true;
  if (QUOTE_RE.test(line) || ITEM_RE.test(line)) return true;
  return (
    line.includes('|') &&
    index + 1 < lines.length &&
    isTableSeparator(lines[index + 1]) &&
    splitTableRow(lines[index + 1]).length === splitTableRow(line).length
  );
}

function renderBlocks(text: string): ReactNode[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let key = 0;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }

    const fence = line.match(FENCE_RE);
    if (fence) {
      const marker = fence[1];
      const lang = fence[2].trim().split(/\s+/)[0] ?? '';
      const body: string[] = [];
      i += 1;
      while (i < lines.length) {
        const close = lines[i].match(FENCE_RE);
        if (close && close[1] === marker && !close[2].trim()) {
          i += 1;
          break;
        }
        body.push(lines[i]);
        i += 1;
      }
      // An unclosed fence (mid-stream) renders what has arrived so far.
      const code = body.join('\n').replace(/\n+$/, '');
      blocks.push(
        <div key={key++} className="chat-codeblock">
          <div className="chat-codeblock-head">
            <span className="chat-codeblock-lang">{lang || 'code'}</span>
            <CopyButton text={code} />
          </div>
          <pre className="chat-codeblock-body">{code}</pre>
        </div>,
      );
      continue;
    }

    const heading = line.match(HEADING_RE);
    if (heading) {
      const level = Math.min(heading[1].length, 4);
      blocks.push(
        <p key={key++} className={`chat-md-heading chat-md-heading-${level}`}>
          {renderInline(heading[2], `h${key}`)}
        </p>,
      );
      i += 1;
      continue;
    }

    if (RULE_RE.test(line)) {
      blocks.push(<hr key={key++} className="chat-md-rule" />);
      i += 1;
      continue;
    }

    if (QUOTE_RE.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length) {
        const match = lines[i].match(QUOTE_RE);
        if (!match) break;
        quoted.push(match[1]);
        i += 1;
      }
      blocks.push(
        <blockquote key={key++} className="chat-md-quote">
          {renderBlocks(quoted.join('\n'))}
        </blockquote>,
      );
      continue;
    }

    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1]) &&
      splitTableRow(lines[i + 1]).length === splitTableRow(line).length &&
      splitTableRow(line).length > 1
    ) {
      const header = splitTableRow(line);
      const aligns = splitTableRow(lines[i + 1]).map((cell) => {
        if (cell.startsWith(':') && cell.endsWith(':')) return 'center' as const;
        if (cell.endsWith(':')) return 'right' as const;
        return 'left' as const;
      });
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        const cells = splitTableRow(lines[i]);
        while (cells.length < header.length) cells.push('');
        rows.push(cells.slice(0, header.length));
        i += 1;
      }
      const tableKey = key++;
      blocks.push(
        <div key={tableKey} className="chat-md-table-wrap">
          <table className="chat-md-table">
            <thead>
              <tr>
                {header.map((cell, cellIndex) => (
                  <th key={cellIndex} style={{ textAlign: aligns[cellIndex] }}>
                    {renderInline(cell, `t${tableKey}h${cellIndex}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex} style={{ textAlign: aligns[cellIndex] }}>
                      {renderInline(cell, `t${tableKey}r${rowIndex}c${cellIndex}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    if (ITEM_RE.test(line)) {
      const items: ListItem[] = [];
      while (i < lines.length) {
        const current = lines[i];
        if (!current.trim()) {
          // A blank line ends the list unless another item follows it.
          let next = i + 1;
          while (next < lines.length && !lines[next].trim()) next += 1;
          if (next < lines.length && ITEM_RE.test(lines[next])) {
            i = next;
            continue;
          }
          break;
        }
        const item = current.match(ITEM_RE);
        if (item) {
          const ordered = /\d/.test(item[2]);
          items.push({
            indent: item[1].replace(/\t/g, '  ').length,
            ordered,
            number: ordered ? parseInt(item[2], 10) : 0,
            text: item[3],
            children: [],
          });
          i += 1;
          continue;
        }
        // Continuation of the previous item (wrapped or indented text),
        // unless a different block starts here.
        if (items.length > 0 && !startsBlock(lines, i)) {
          items[items.length - 1].text += `\n${current.trim()}`;
          i += 1;
          continue;
        }
        break;
      }
      blocks.push(renderList(nestItems(items), `l${key++}`));
      continue;
    }

    const paragraph: string[] = [line.trim()];
    i += 1;
    while (i < lines.length && lines[i].trim() && !startsBlock(lines, i)) {
      paragraph.push(lines[i].trim());
      i += 1;
    }
    const paragraphKey = key++;
    blocks.push(<p key={paragraphKey}>{renderInline(paragraph.join('\n'), `p${paragraphKey}`)}</p>);
  }

  return blocks;
}

// Group flat items into one nesting level by indent. Deeper indents than
// the first nested level collapse into it instead of nesting further.
function nestItems(items: ListItem[]): ListItem[] {
  const roots: ListItem[] = [];
  for (const item of items) {
    const parent = roots[roots.length - 1];
    if (parent && item.indent > parent.indent) {
      parent.children.push(item);
    } else {
      roots.push(item);
    }
  }
  return roots;
}

function renderList(items: ListItem[], keyPrefix: string): ReactNode {
  const ordered = items[0]?.ordered ?? false;
  const start = ordered && items[0].number !== 1 ? items[0].number : undefined;
  const children = items.map((item, index) => {
    const task = item.text.match(/^\[([ xX])\]\s+(.*)$/s);
    return (
      <li key={index}>
        {task ? (
          <input
            type="checkbox"
            className="chat-md-task"
            checked={task[1].toLowerCase() === 'x'}
            disabled
            readOnly
            aria-label={task[1].toLowerCase() === 'x' ? 'Done' : 'Not done'}
          />
        ) : null}
        {renderInline(task ? task[2] : item.text, `${keyPrefix}-${index}`)}
        {item.children.length > 0
          ? renderList(item.children, `${keyPrefix}-${index}n`)
          : null}
      </li>
    );
  });
  return ordered ? (
    <ol key={keyPrefix} className="chat-md-list" start={start}>
      {children}
    </ol>
  ) : (
    <ul key={keyPrefix} className="chat-md-list">
      {children}
    </ul>
  );
}

// --- Inline level ----------------------------------------------------------

const LINK_RE =
  /^\[([^\]]+)\]\(\s*(https?:\/\/(?:[^\s()]|\([^\s()]*\))+?)(?:\s+"[^"]*")?\s*\)/;
const IMAGE_RE =
  /^!\[([^\]]*)\]\(\s*(https?:\/\/(?:[^\s()]|\([^\s()]*\))+?)(?:\s+"[^"]*")?\s*\)/;
const BARE_URL_RE = /^https?:\/\/[^\s<>"']+/;

function findClosing(
  text: string,
  marker: string,
  from: number,
): number {
  let index = text.indexOf(marker, from);
  while (index !== -1) {
    const before = text[index - 1];
    const after = text[index + marker.length];
    const content = text.slice(from, index);
    const valid =
      content.length > 0 &&
      !/\s/.test(before) &&
      // Underscore emphasis must end at a word boundary so identifiers
      // like kswapd0_worker_thread keep their underscores.
      !(marker.startsWith('_') && after !== undefined && /[\p{L}\p{N}]/u.test(after)) &&
      // A single * or _ closer must not be half of a ** or __ pair.
      !(marker.length === 1 && (before === marker || after === marker));
    if (valid) return index;
    index = text.indexOf(marker, index + 1);
  }
  return -1;
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let literal = '';
  let key = 0;

  const flush = () => {
    if (!literal) return;
    const parts = literal.split('\n');
    parts.forEach((part, index) => {
      if (index > 0) nodes.push(<br key={`${keyPrefix}-br${key++}`} />);
      if (part) nodes.push(part);
    });
    literal = '';
  };
  const push = (node: ReactNode) => {
    flush();
    nodes.push(node);
  };

  let i = 0;
  while (i < text.length) {
    const rest = text.slice(i);
    const char = text[i];

    if (char === '\\' && i + 1 < text.length && /[\\`*_[\]()#+\-.!|~>]/.test(text[i + 1])) {
      literal += text[i + 1];
      i += 2;
      continue;
    }

    if (char === '`') {
      const double = rest.startsWith('``');
      const marker = double ? '``' : '`';
      const close = text.indexOf(marker, i + marker.length);
      if (close !== -1) {
        let content = text.slice(i + marker.length, close);
        if (!content.includes('\n') || double) {
          if (
            content.length > 2 &&
            content.startsWith(' ') &&
            content.endsWith(' ') &&
            content.trim()
          ) {
            content = content.slice(1, -1);
          }
          push(
            <code key={`${keyPrefix}-c${key++}`} className="chat-inline-code">
              {content}
            </code>,
          );
          i = close + marker.length;
          continue;
        }
      }
      literal += char;
      i += 1;
      continue;
    }

    const image = rest.match(IMAGE_RE);
    if (image) {
      // Images render as a link to the source instead of loading remote
      // content into the panel.
      push(
        <a
          key={`${keyPrefix}-a${key++}`}
          href={image[2]}
          target="_blank"
          rel="noopener noreferrer"
        >
          {image[1] || image[2]}
        </a>,
      );
      i += image[0].length;
      continue;
    }

    const link = rest.match(LINK_RE);
    if (link) {
      const linkKey = `${keyPrefix}-a${key++}`;
      push(
        <a key={linkKey} href={link[2]} target="_blank" rel="noopener noreferrer">
          {renderInline(link[1], linkKey)}
        </a>,
      );
      i += link[0].length;
      continue;
    }

    const emphasis = matchEmphasis(text, i);
    if (emphasis) {
      const innerKey = `${keyPrefix}-e${key++}`;
      const inner = renderInline(emphasis.content, innerKey);
      if (emphasis.kind === 'bold') push(<strong key={innerKey}>{inner}</strong>);
      else if (emphasis.kind === 'italic') push(<em key={innerKey}>{inner}</em>);
      else if (emphasis.kind === 'both')
        push(
          <strong key={innerKey}>
            <em>{inner}</em>
          </strong>,
        );
      else push(<del key={innerKey}>{inner}</del>);
      i = emphasis.end;
      continue;
    }

    if (
      (rest.startsWith('http://') || rest.startsWith('https://')) &&
      (i === 0 || /[\s([{"']/.test(text[i - 1]))
    ) {
      const urlMatch = rest.match(BARE_URL_RE);
      if (urlMatch) {
        let url = urlMatch[0];
        // Sentence punctuation and unbalanced closers are not part of it.
        while (/[.,;:!?'"”’]$/.test(url)) url = url.slice(0, -1);
        while (
          (url.endsWith(')') && url.split(')').length > url.split('(').length) ||
          (url.endsWith(']') && url.split(']').length > url.split('[').length)
        ) {
          url = url.slice(0, -1);
        }
        if (url.length > 'https://'.length) {
          push(
            <a
              key={`${keyPrefix}-a${key++}`}
              href={url}
              target="_blank"
              rel="noopener noreferrer"
            >
              {url}
            </a>,
          );
          i += url.length;
          continue;
        }
      }
    }

    literal += char;
    i += 1;
  }
  flush();
  return nodes;
}

function matchEmphasis(
  text: string,
  i: number,
): { kind: 'bold' | 'italic' | 'both' | 'strike'; content: string; end: number } | null {
  const rest = text.slice(i);
  const before = i > 0 ? text[i - 1] : '';

  const attempts: Array<{
    marker: string;
    kind: 'bold' | 'italic' | 'both' | 'strike';
  }> = [];
  if (rest.startsWith('***')) attempts.push({ marker: '***', kind: 'both' });
  if (rest.startsWith('___')) attempts.push({ marker: '___', kind: 'both' });
  if (rest.startsWith('**')) attempts.push({ marker: '**', kind: 'bold' });
  if (rest.startsWith('__')) attempts.push({ marker: '__', kind: 'bold' });
  if (rest.startsWith('~~')) attempts.push({ marker: '~~', kind: 'strike' });
  if (rest.startsWith('*') && !rest.startsWith('**'))
    attempts.push({ marker: '*', kind: 'italic' });
  if (rest.startsWith('_') && !rest.startsWith('__'))
    attempts.push({ marker: '_', kind: 'italic' });

  for (const attempt of attempts) {
    const { marker } = attempt;
    const contentStart = i + marker.length;
    const first = text[contentStart];
    if (first === undefined || /\s/.test(first)) continue;
    // Underscore emphasis cannot open inside a word.
    if (marker.startsWith('_') && /[\p{L}\p{N}]/u.test(before)) continue;
    const close = findClosing(text, marker, contentStart);
    if (close === -1) continue;
    return {
      kind: attempt.kind,
      content: text.slice(contentStart, close),
      end: close + marker.length,
    };
  }
  return null;
}
