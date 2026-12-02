import { CompactConsoleLogger } from './compact-console.logger';

const plain = (value: unknown) => String(value).replace(/\u001b\[[0-9;]*m/g, '');
describe('Compact console logging', () => {
  let stdout: jest.SpyInstance, stderr: jest.SpyInstance;
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date(2026, 11, 2, 18, 38, 55));
    stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });
  afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });

  it('uses a compact 24-hour timestamp, unpadded level and useful module context', () => {
    new CompactConsoleLogger('QueueRegistryService', { timestamp: true }).log('Queue registered: callback');
    expect(plain(stdout.mock.calls[0][0])).toBe('2026/12/02 18:38:55 LOG [QueueRegistryService] Queue registered: callback\n');
  });

  it('omits the generic HTTP context while preserving request details and message spacing', () => {
    new CompactConsoleLogger().warn('GET /tasks 503 HTTP timeout; value="a  b"', 'HTTP');
    expect(plain(stdout.mock.calls[0][0])).toBe('2026/12/02 18:38:55 WARN GET /tasks 503 HTTP timeout; value="a  b"\n');
  });

  it('zero-pads dates and midnight instead of using locale-dependent AM/PM', () => {
    jest.setSystemTime(new Date(2026, 0, 3, 0, 4, 5));
    new CompactConsoleLogger().log('ready');
    expect(plain(stdout.mock.calls[0][0])).toBe('2026/01/03 00:04:05 LOG ready\n');
  });

  it('keeps error details and the complete multiline stack on stderr', () => {
    const stack = 'Error: failed\n    at submit (task.ts:1:2)\n    at process (job.ts:3:4)';
    new CompactConsoleLogger('TaskService').error('submission failed', stack);
    expect(stdout).not.toHaveBeenCalled();
    expect(plain(stderr.mock.calls[0][0])).toBe('2026/12/02 18:38:55 ERROR [TaskService] submission failed\n');
    expect(stderr.mock.calls[1][0]).toBe(stack + '\n');
  });

  it('retains structured objects, bigints and multiple messages', () => {
    new CompactConsoleLogger().log({ taskId: 'job-1', usage: 12n }, 'second message', 'Billing');
    expect(stdout).toHaveBeenCalledTimes(2);
    expect(plain(stdout.mock.calls[0][0])).toContain('LOG [Billing] Object:\n');
    expect(plain(stdout.mock.calls[0][0])).toContain('"usage": "12"');
    expect(plain(stdout.mock.calls[1][0])).toBe('2026/12/02 18:38:55 LOG [Billing] second message\n');
  });

  it('respects configured log levels and preserves fatal severity', () => {
    const logger = new CompactConsoleLogger('Bootstrap', { logLevels: ['error', 'fatal'] });
    logger.log('hidden'); logger.debug('hidden'); logger.warn('hidden');
    expect(stdout).not.toHaveBeenCalled();
    logger.fatal('unrecoverable');
    expect(plain(stdout.mock.calls[0][0])).toBe('2026/12/02 18:38:55 FATAL [Bootstrap] unrecoverable\n');
  });
});
