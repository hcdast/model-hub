/** Shared detection only; prose requires semantic analysis to produce a production plan. */
export function cleanScriptLine(line: string): string {
  return line.trim().replace(/^#{1,6}\s*/, '').replace(/^[-*+]\s+/, '').replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/__([^_\n]+)__/g, '$1').trim();
}
export const SCRIPT_SCENE_HEADING = /^(?:\d+[-－.]\d+(?:\s|[：:])|(?:场景|场次)\s*\d+|[内外][景\s]|(?:INT|EXT|INT\/EXT)\.)/i;
export const SCRIPT_FIELD = /^(人物|角色|场景|道具|音效|音乐|BGM)[：:]\s*(.*)$/i;
export function scriptSourceFormat(source: string): 'screenplay' | 'prose' {
  const lines = source.replace(/\r\n?/g, '\n').split('\n').map(cleanScriptLine).filter(Boolean);
  if (lines.some(line => SCRIPT_FIELD.test(line) || SCRIPT_SCENE_HEADING.test(line))) return 'screenplay';
  const content = lines.filter(line => !/^第\s*[一二三四五六七八九十百\d]+\s*[集章]/.test(line));
  const dialogue = content.filter(line => /^[^。！？“”「」：:]{1,20}(?:[（(][^）)]*[）)])?[：:]\s*\S/.test(line));
  return dialogue.length > 0 && dialogue.length >= content.length / 2 && content.every(line => line.length <= 300) ? 'screenplay' : 'prose';
}

/** Split at sentence ends outside quotes, preserving every character and source line. */
export function scriptTextSegments(line: string): string[] {
  const result: string[] = []; let start = 0; const quotes: string[] = [];
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '“' || ch === '「' || ch === '『') quotes.push(ch === '“' ? '”' : ch === '「' ? '」' : '』');
    else if (ch === quotes[quotes.length - 1]) quotes.pop();
    else if (ch === '"') { if (quotes[quotes.length - 1] === '"') quotes.pop(); else quotes.push('"'); }
    if (!quotes.length && /[。！？!?]/.test(ch)) { result.push(line.slice(start, i + 1)); start = i + 1; }
  }
  if (start < line.length) result.push(line.slice(start));
  return result.filter(part => part.trim());
}
