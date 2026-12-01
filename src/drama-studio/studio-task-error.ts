/** Only stable error codes are exposed; provider messages can contain credentials. */
export function studioTaskError(task: { status: string; error?: { code?: string } }) {
  if (task.status === 'SUCCESS') return '模型已完成，但未找到可用输出，请联系管理员检查模型输出配置';
  if (task.status === 'TIMEOUT') return '模型任务已超时，请重试或选择其他模型';
  const code = String(task.error?.code || '');
  if (/(?:^|_)(?:401|403)$/.test(code)) return '供应商认证失败，请联系管理员检查该通道账号，或选择其他供应商模型';
  if (/(?:^|_)429$/.test(code)) return '供应商请求过于频繁，请稍后重试或选择其他模型';
  return `模型任务失败${/^[A-Z\d_]{1,60}$/.test(code) ? `（${code}）` : ''}，请查看任务记录后重试`;
}
