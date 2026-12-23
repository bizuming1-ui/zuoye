import type { ReactNode } from "react";

/** A tiny, dependency-free, XSS-safe Markdown renderer (no raw HTML is ever injected). */

const INLINE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)|https?:\/\/[^\s)<]+)/g;

function inline(text: string, keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const m of text.matchAll(INLINE)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push(text.slice(last, idx));
    const tok = m[0];
    const key = `${keyPrefix}-${i++}`;
    if (tok.startsWith("`")) {
      out.push(
        <code key={key} className="rounded-md bg-white/[0.09] px-1.5 py-0.5 font-mono text-[0.86em] text-[#ffd60a]/90">
          {tok.slice(1, -1)}
        </code>,
      );
    } else if (tok.startsWith("**")) {
      out.push(
        <strong key={key} className="font-semibold text-white">
          {tok.slice(2, -2)}
        </strong>,
      );
    } else if (tok.startsWith("[")) {
      const mm = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(tok)!;
      out.push(
        <a key={key} href={mm[2]} target="_blank" rel="noreferrer noopener" className="text-[#409cff] underline-offset-2 hover:underline">
          {mm[1]}
        </a>,
      );
    } else {
      out.push(
        <a key={key} href={tok} target="_blank" rel="noreferrer noopener" className="break-all text-[#409cff] underline-offset-2 hover:underline">
          {tok}
        </a>,
      );
    }
    last = idx + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Markdown({ text }: { text: string }) {
  const nodes: ReactNode[] = [];
  const parts = text.split(/```/);
  parts.forEach((part, pi) => {
    if (pi % 2 === 1) {
      const nl = part.indexOf("\n");
      const lang = nl >= 0 ? part.slice(0, nl).trim() : "";
      const code = (nl >= 0 ? part.slice(nl + 1) : part).replace(/\n$/, "");
      nodes.push(
        <div key={`c${pi}`} className="my-3 overflow-hidden rounded-xl bg-[#0c0c0e] hairline">
          {lang && <div className="border-b border-white/[0.06] px-3 py-1.5 text-[11px] uppercase tracking-wider text-white/40">{lang}</div>}
          <pre className="overflow-x-auto p-3 font-mono text-[12.5px] leading-relaxed text-white/85">{code}</pre>
        </div>,
      );
      return;
    }
    part
      .split(/\n{2,}/)
      .map((b) => b.replace(/^\n+|\n+$/g, ""))
      .filter(Boolean)
      .forEach((block, bi) => {
        const key = `p${pi}-${bi}`;
        const lines = block.split("\n");
        const heading = /^(#{1,4})\s+(.*)$/.exec(lines[0]);
        if (heading && lines.length === 1) {
          const size = ["text-xl", "text-lg", "text-[17px]", "text-base"][heading[1].length - 1];
          nodes.push(
            <h3 key={key} className={`mb-1 mt-4 font-semibold tracking-tight text-white ${size}`}>
              {inline(heading[2], key)}
            </h3>,
          );
        } else if (lines.every((l) => /^\s*[-*•]\s+/.test(l))) {
          nodes.push(
            <ul key={key} className="my-2 list-disc space-y-1 pl-5 marker:text-white/30">
              {lines.map((l, i) => (
                <li key={i}>{inline(l.replace(/^\s*[-*•]\s+/, ""), `${key}-${i}`)}</li>
              ))}
            </ul>,
          );
        } else if (lines.every((l) => /^\s*\d+[.)]\s+/.test(l))) {
          nodes.push(
            <ol key={key} className="my-2 list-decimal space-y-1 pl-5 marker:text-white/40">
              {lines.map((l, i) => (
                <li key={i}>{inline(l.replace(/^\s*\d+[.)]\s+/, ""), `${key}-${i}`)}</li>
              ))}
            </ol>,
          );
        } else {
          nodes.push(
            <p key={key} className="my-2">
              {lines.map((l, i) => (
                <span key={i}>
                  {i > 0 && <br />}
                  {inline(l, `${key}-${i}`)}
                </span>
              ))}
            </p>,
          );
        }
      });
  });
  return <div className="text-[15px] leading-[1.6] text-[#f5f5f7]/90">{nodes}</div>;
}
