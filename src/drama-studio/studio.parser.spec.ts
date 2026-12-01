import { analysisPrompt, parseModelAnalysis, parseScript } from './studio.parser';
import { scriptSourceFormat, scriptTextSegments } from './studio-script-format';
import { projectFromParse } from './studio.domain';

describe('Studio script and prose import', () => {
  const prose = '夜深了，旧钟表铺里只剩下林晚。林晚说：“你终于来了。时间不多了！”陌生人站在门口。林晚问：“你带来怀表了吗？”';
  it('distinguishes pasted prose from explicit screenplay fields and dialogue', () => {
    expect(scriptSourceFormat(prose)).toBe('prose');
    expect(scriptSourceFormat('**人物：** 林晚、陌生人\n**场景：** 旧钟表铺\n林晚：你好')).toBe('screenplay');
    expect(scriptSourceFormat('林晚：你好\n陌生人：再见')).toBe('screenplay');
  });
  it('does not pretend that prose fragments constitute a semantic production plan', () => {
    const parsed = parseScript(prose), episode = parsed.episodes[0];
    expect(parsed).toMatchObject({ method: 'format', sourceFormat: 'prose' });
    expect(parsed.warnings.join('')).toContain('不是完整分镜');
    expect(episode.text).toBe(prose);
    expect(episode.shots.length).toBeGreaterThan(1);
    expect(episode.shots.every(s => s.sourceLine === 1)).toBe(true);
    expect(episode.characters.map(c => c.name)).toContain('林晚');
    expect(episode.characters.map(c => c.name)).not.toContain('林晚说');
    expect(episode.scenes).toEqual([]); // The implicit location requires semantic analysis.
  });
  it('preserves quoted dialogue and every character when splitting a long paragraph', () => {
    const parts = scriptTextSegments(prose);
    expect(parts.join('')).toBe(prose);
    expect(parts.some(p => p.includes('“你终于来了。时间不多了！”'))).toBe(true);
    const parsed = parseScript('人物：林晚\n场景：旧钟表铺\n' + prose.repeat(8));
    expect(parsed.episodes[0].shots.length).toBeGreaterThan(8);
    expect(parsed.episodes[0].shots.every(s => s.sourceLine === 3)).toBe(true);
  });
  it('extracts markdown screenplay metadata and retains source line addresses', () => {
    const parsed = parseScript('## 第1集 来信\n**人物：** 林晚、陌生人\n**场景：** 旧钟表铺\n**道具：** 旧怀表、信\n**林晚：** “你来了。”\n林晚轻声说：“别走。”');
    const e = parsed.episodes[0];
    expect(e.characters.map(c => c.name)).toEqual(['林晚', '陌生人']);
    expect(e.scenes[0].name).toBe('旧钟表铺'); expect(e.props).toHaveLength(2);
    expect(e.shots[0]).toMatchObject({ speaker: '林晚', sourceLine: 5 });
    expect(e.shots[1]).toMatchObject({ speaker: '林晚', dialogue: '“别走。”', sourceLine: 6 });
    expect(projectFromParse(parsed, {}).nodes.filter(n => n.type === 'character')).toHaveLength(2);
  });
  it('accepts structured AI prose analysis while preserving the exact imported source', () => {
    const output = { title: '午夜来信', episodes: [{ characters: [{ name: '林晚', description: '' }, { name: '陌生人', description: '' }], scenes: [{ name: '旧钟表铺', description: '夜' }], props: [{ name: '怀表', description: '' }], shots: [{ title: '午夜的钟表铺', description: '林晚在店内等待', dialogue: '', speaker: '', duration: 5, sourceLine: 1, characters: ['林晚'], scene: '旧钟表铺' }] }] };
    const parsed = parseModelAnalysis(prose, JSON.stringify(output));
    expect(parsed.method).toBe('ai'); expect(parsed.episodes[0].text).toBe(prose);
    const project = projectFromParse(parsed, {});
    expect(project.nodes.filter(n => ['character', 'scene', 'prop'].includes(n.type))).toHaveLength(4);
    expect(project.nodes.find(n => n.id === project.shots[0].imageNodeId)?.refs).toHaveLength(2);
  });
  it('rejects empty AI output instead of presenting an empty successful analysis', () => {
    expect(() => parseModelAnalysis(prose, JSON.stringify({ title: '空结果', episodes: [{ characters: [], scenes: [], props: [], shots: [] }] }))).toThrow('未提取到有效镜头');
    expect(() => parseModelAnalysis(prose, JSON.stringify({ title: '空结果', episodes: [{ characters: [], scenes: [], props: [], shots: [{ title: '片段' }] }] }))).toThrow('未识别出角色');
  });
  it('lets AI plan long prose independently of local sentence counts', () => {
    const source = '林晚在钟表铺等待。'.repeat(600);
    expect(() => parseScript(source)).toThrow('超过 500');
    expect(analysisPrompt(source)).toContain(source);
  });
  it('keeps appendix material in the source while excluding it from filmed fragments and AI input', () => {
    const source = '我走在街头，忽然听见有人叫我。送我名字：三合。老爷爷笑着点头道：“施主请留步。”\n【篇外——后补的话：不要迷信。\n《道德经》讲：上德不德。';
    const parsed = parseScript(source), episode = parsed.episodes[0];
    expect(episode.text).toBe(source);
    expect(episode.characters).toEqual([]);
    expect(episode.shots.map(s => s.description).join('')).not.toContain('上德不德');
    expect(parsed.warnings.join('')).toContain('仅作参考');
    expect(analysisPrompt(source)).not.toContain('上德不德');
  });
  it('does not instruct a voice-over speaker to open their mouth', () => {
    const shot = parseScript('人物：三合\n场景：街道\n三合（画外音，中景跟拍）：我也曾有豪情壮志。').episodes[0].shots[0];
    expect(shot.speaker).toBe('三合');
    expect(shot.description).toContain('画外音');
    expect(shot.description).not.toContain('说话');
  });
});
