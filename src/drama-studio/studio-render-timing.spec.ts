import { execFile } from 'child_process';
import { promisify } from 'util';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { StudioRenderService, subtitleText } from './studio.render';
import { studioFfmpeg, studioFfprobe } from './studio-media-tools';
import { downloadDramaMedia } from '../short-drama/drama-render.service';

jest.mock('../short-drama/drama-render.service', () => ({ ...jest.requireActual('../short-drama/drama-render.service'), downloadDramaMedia: jest.fn() }));
const exec = promisify(execFile);

it('keeps 18 clip cuts and subtitle duration aligned without accumulating AAC padding', async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'studio-timing-test-'));
  try {
    const input = join(dir, 'input.mp4'), output = join(dir, 'output.mp4');
    await exec(studioFfmpeg(), ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=72x128:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '0.4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', input], {windowsHide:true});
    (downloadDramaMedia as jest.Mock).mockResolvedValue(await fs.readFile(input));
    let finalState: any;
    const records = { updateOne: async (_query: unknown, value: any) => { if (value.$set.status) finalState = value.$set; } };
    const assets = { modelInputUrl: async (_owner: string, url: string) => url, upload: async (_owner: string, file: any) => { await fs.writeFile(output, file.buffer); return {id:'output',url:'https://media.example/output.mp4'}; } };
    const service = new StudioRenderService(records as any, {} as any, assets as any, {} as any);
    const clips = Array.from({length:18}, () => ({visual:'https://media.example/input.mp4',image:false,audioSource:'video',duration:.2,dialogue:'你好'}));
    await service.render({data:{id:'timing',ownerId:'owner',title:'timing',mode:'final',ratio:'9:16',mix:{voiceVolume:100,originalVolume:100,musicVolume:30},clips}} as any);
    expect(finalState.status).toBe('succeeded');
    const {stdout} = await exec(studioFfprobe(), ['-v','error','-show_entries','format=duration:stream=codec_type,duration,nb_frames','-of','json',output], {windowsHide:true});
    const probe = JSON.parse(stdout);
    expect(Math.abs(Number(probe.format.duration) - 3.6)).toBeLessThan(.045);
    expect(Number(probe.streams.find((s: any)=>s.codec_type==='video').nb_frames)).toBe(90);
    expect(subtitleText(clips)).toContain('00:00:03,400 --> 00:00:03,600');
  } finally { await fs.rm(dir, {recursive:true,force:true}); }
}, 60000);
