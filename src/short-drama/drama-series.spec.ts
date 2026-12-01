import { emptyDramaPlan, type DramaPlan, type DramaCandidate } from './drama.types';
import { addDramaEpisode, switchDramaEpisode } from './drama-series';
import { dramaFingerprint, generationFingerprint, normalizeDramaPlan, validateSelections } from './drama-plan';
import { adoptScript } from './drama-script-merge';
import { dramaPrompt } from './drama.service';
import { exportVersionState, renderManifest } from './drama-version';
import { dramaTemplateSnapshot } from '../creation/creation-template-snapshot';
import { appendDramaStage } from '../creation/drama-stage-template';
import { boundedDramaHistory } from './drama-history';

const plan = (): DramaPlan => ({ ...emptyDramaPlan(), story: '小雨收到来信。', styleDescription: '暖灰色调、纸张纹理',
  characters: [{ id: 'rain', name: '小雨', description: '短发，米色风衣', selected: 'portrait', voiceBinding: { name: '小雨的声音', configId: '123456789012345678901234', parameters: { voice_id: 'warm' } } }],
  shots: [{ id: 'shot-1', title: '来信', description: '窗边读信', narration: '信来了。', duration: 5, characterIds: ['rain'], speakerId: 'rain', shotSize: '中近景', cameraAngle: '平视', cameraMovement: '缓慢推近', soundEffects: '风声' }] });

describe('Series cast and episode isolation', () => {
  it('round-trips episodes without copying the shared cast or losing selections and shot direction', () => {
    const original = plan(), second = addDramaEpisode(original,'episode-2');
    expect(second.characters).toBe(original.characters);
    expect(second.shots).toEqual([]);
    second.story = '第二集';
    const restored = switchDramaEpisode(normalizeDramaPlan(second),'episode-1');
    expect(restored.shots).toEqual(original.shots);
    expect(restored.characters).toEqual(original.characters);
    expect(restored.episodes?.[0].story).toBe('第二集');
    expect(dramaFingerprint(second,'image','shot-1')).toBe(dramaFingerprint(original,'image','shot-1'));
  });
  it('rejects duplicate cross-episode shot IDs and unauthorized selections hidden in inactive episodes', () => {
    const second = addDramaEpisode(plan(),'episode-2');
    expect(() => normalizeDramaPlan({...second,shots:plan().shots})).toThrow('跨集镜头');
    expect(() => validateSelections(second,[])).toThrow('选用素材');
    expect(() => normalizeDramaPlan({...second,episodes:[{...second.episodes![0],shots:[{...plan().shots[0],speakerId:'missing'}]}]})).toThrow('说话角色');
  });
  it('adopts a new episode breakdown while preserving canonical identity, portrait, voice and other episodes', () => {
    const original = addDramaEpisode(plan(),'episode-2');
    const incoming = {...plan(),story:'小雨走出门。',characters:[{id:'new-rain',name:'小雨',description:'长发红裙'}],shots:[{...plan().shots[0],id:'new-shot',characterIds:['new-rain'],speakerId:'new-rain'}]};
    const result = adoptScript(original,incoming,{mode:'episode',shots:[]}).plan;
    expect(result.characters).toEqual(original.characters);
    expect(result.shots[0].characterIds).toEqual(['rain']);
    expect(result.shots[0].speakerId).toBe('rain');
    expect(result.episodes).toEqual(original.episodes);
    expect(result.styleDescription).toBe(original.styleDescription);
  });
  it('composes editable role prompts and propagates camera fields without rendering dialogue as image text', () => {
    const p = plan();
    p.characterConstraints = '纯白背景，全身 A-Pose';
    expect(dramaPrompt(p,'character','rain')).toContain('角色限制：纯白背景，全身 A-Pose');
    for (const kind of ['character','image','video'] as const) expect(dramaPrompt(p,kind,kind==='character'?'rain':'shot-1')).toContain(p.styleDescription);
    expect(dramaPrompt(p,'image','shot-1')).toContain('景别：中近景。视角：平视。运镜：缓慢推近');
    expect(dramaPrompt(p,'image','shot-1')).not.toContain('信来了。');
    expect(dramaPrompt({...p,scriptGoal:'optimize'},'script','project')).toContain('保留主线、因果');
    const original = generationFingerprint(p,'character','rain','turnaround');
    p.characters[0].turnaround = 'turnaround-candidate';
    expect(generationFingerprint(p,'character','rain','turnaround')).toBe(original);
    p.characters[0].selected = 'new-portrait';
    expect(generationFingerprint(p,'character','rain','turnaround')).not.toBe(original);
  });
  it('isolates exported versions by episode', () => {
    const first = plan(), second = addDramaEpisode(first,'episode-2');
    const candidate = {id:'film-1',kind:'export',status:'succeeded',url:'https://media.example/first.mp4',renderSource:{revision:1,manifest:renderManifest(first)}} as DramaCandidate;
    expect(exportVersionState(second,[candidate]).exports).toEqual([]);
    expect(exportVersionState(first,[candidate]).matched?.id).toBe('film-1');
  });
  it('removes private selections from every template episode and remaps speakers when importing a stage', () => {
    const p = plan();
    p.characters[0].turnaround = 'private-turnaround';
    p.shots[0].voice = 'private-voice';
    const template = dramaTemplateSnapshot(addDramaEpisode(p,'episode-2'));
    expect(template.characters[0].selected).toBeUndefined();
    expect(template.characters[0].turnaround).toBeUndefined();
    expect(template.characters[0].voiceBinding).toBeUndefined();
    expect(template.episodes?.[0].shots[0].voice).toBeUndefined();
    const appended = appendDramaStage(emptyDramaPlan(),p,'storyboard');
    expect(appended.shots[0].speakerId).toBe(appended.characters[0].id);
    expect(appended.characters[0].id).not.toBe('rain');
  });
  it('bounds large multi-episode history snapshots while preserving the latest revision', () => {
    const large = {...plan(),story:'字'.repeat(300000)};
    const history = Array.from({length:20},(_,revision)=>({revision,plan:large,savedAt:new Date(0)}));
    const result = boundedDramaHistory(history,{revision:20,plan:large,savedAt:new Date()});
    expect(Buffer.byteLength(JSON.stringify(result),'utf8')).toBeLessThan(6 * 1024 * 1024);
    expect(result[result.length - 1].revision).toBe(20);
    expect(history).toHaveLength(20);
  });
});
