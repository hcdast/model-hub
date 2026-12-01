import { isAxiosError } from 'axios';
import { dramaApi, type DramaProject } from '../services/drama-api';
import { getApiErrorMessage } from '../store/auth-store';
import { useDramaGenerationState } from './useDramaGenerationState';

/** A writing action submits directly. Keep ambiguous submissions on the same quote when retried. */
export function useDramaScriptGeneration(scope: string, flush: () => Promise<DramaProject | undefined>, onStarted: (project: DramaProject) => void) {
  const state = useDramaGenerationState(scope);
  const start = async () => {
    if (state.read().submitting) return;
    state.update({ submitting: true, submitError: '' });
    try {
      const saved = await flush();
      if (!saved) throw new Error('请先保存剧情再继续');
      if (!saved.plan.story.trim()) throw new Error('先填写剧情，再优化或拆解');
      if (saved.archived) throw new Error('请先恢复已归档作品');
      let quoteId = state.read().attemptedQuote;
      if (!quoteId) {
        if (saved.candidates.some(c => c.kind === 'script' && ['pending', 'running'].includes(c.status))) throw new Error('剧情正在处理中，请等待结果');
        const quote = await dramaApi.quote(saved.id, 'script', ['project'], saved.plan.production?.models?.script);
        quoteId = quote.id;
        state.update({ attemptedQuote: quoteId });
      }
      const started = await dramaApi.generate(saved.id, quoteId);
      state.update({ attemptedQuote: undefined });
      onStarted(started);
    } catch (e) {
      // A lost response or resumable conflict may have created paid tasks already.
      // Reuse that quote rather than creating a second request on the next click.
      if (isAxiosError(e) && e.response && e.response.status < 500 && ![408, 409].includes(e.response.status)) state.update({ attemptedQuote: undefined });
      state.update({ submitError: getApiErrorMessage(e, e instanceof Error && !isAxiosError(e) ? e.message : '剧情处理提交失败，请重试；已提交的请求会继续使用原任务。') });
    } finally { state.update({ submitting: false }); }
  };
  return { submitting: state.submitting, error: state.submitError, uncertain: !!state.attemptedQuote, start };
}
