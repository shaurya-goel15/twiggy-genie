import { Fragment, ReactNode } from "react";

function renderInline(line: string): ReactNode[] {
  const tokens = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return tokens.map((tok, i) => {
    if (tok.startsWith("**") && tok.endsWith("**") && tok.length > 4) {
      return (
        <strong key={i} className="font-semibold">
          {tok.slice(2, -2)}
        </strong>
      );
    }
    if (tok.startsWith("`") && tok.endsWith("`") && tok.length > 2) {
      return (
        <code key={i} className="px-1 py-0.5 rounded bg-subtle font-mono text-[12px]">
          {tok.slice(1, -1)}
        </code>
      );
    }
    return <Fragment key={i}>{tok}</Fragment>;
  });
}

export function MarkdownText({ text }: { text: string }) {
  const lines = text.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let listItems: string[] = [];
  let tableRows: string[][] = [];

  const flushList = (key: string) => {
    if (listItems.length === 0) return;
    blocks.push(
      <ul key={key} className="list-disc pl-5 space-y-1">
        {listItems.map((item, idx) => (
          <li key={idx}>{renderInline(item)}</li>
        ))}
      </ul>
    );
    listItems = [];
  };

  const flushTable = (key: string) => {
    if (tableRows.length === 0) return;
    const [head, ...body] = tableRows;
    blocks.push(
      <div key={key} className="overflow-x-auto">
        <table className="w-full text-xs border-collapse border border-hairline">
          <thead>
            <tr className="bg-surface/60">
              {head.map((cell, ci) => (
                <th key={ci} className="border border-hairline px-2 py-1 text-left font-medium">
                  {renderInline(cell)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.map((row, ri) => (
              <tr key={ri}>
                {row.map((cell, ci) => (
                  <td key={ci} className="border border-hairline px-2 py-1">
                    {renderInline(cell)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
    tableRows = [];
  };

  lines.forEach((raw, idx) => {
    const trimmed = raw.trim();
    if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
      flushList(`list_${idx}`);
      const cells = trimmed
        .slice(1, -1)
        .split("|")
        .map((c) => c.trim());
      if (cells.every((c) => /^:?-{2,}:?$/.test(c))) return;
      tableRows.push(cells);
      return;
    }
    flushTable(`tbl_${idx}`);
    const bullet = raw.match(/^\s*(?:[-*]|\d+\.)\s+(.+)$/);
    if (bullet) {
      listItems.push(bullet[1]);
      return;
    }
    flushList(`list_${idx}`);
    if (!trimmed) {
      blocks.push(<div key={`gap_${idx}`} className="h-1.5" />);
      return;
    }
    blocks.push(<p key={`p_${idx}`}>{renderInline(raw)}</p>);
  });
  flushTable("tbl_end");
  flushList("list_end");

  return <div className="space-y-1.5">{blocks}</div>;
}
