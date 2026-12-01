export enum SystemEventType {
  // Task lifecycle
  TASK_SUCCESS = 'task_success',
  TASK_FAILED = 'task_failed',
  TASK_TIMEOUT = 'task_timeout',
  // Provider
  PROVIDER_ERROR = 'provider_error',
  PROVIDER_RATE_LIMITED = 'provider_rate_limited',
  PROVIDER_UNAVAILABLE = 'provider_unavailable',
  // Provider 熔断器状态转换
  PROVIDER_CIRCUIT_OPEN = 'provider_circuit_open',
  PROVIDER_CIRCUIT_CLOSED = 'provider_circuit_closed',
  PROVIDER_CIRCUIT_HALF_OPEN = 'provider_circuit_half_open',
  // Queue
  QUEUE_BACKLOG_HIGH = 'queue_backlog_high',
  QUEUE_STALLED = 'queue_stalled',
  // Account
  ACCOUNT_BALANCE_LOW = 'account_balance_low',
  ACCOUNT_DISABLED = 'account_disabled',
  SOCIAL_PUBLISH_ALERT = 'social_publish_alert',
  SOCIAL_PUBLISH_RECOVERED = 'social_publish_recovered',
}

export enum EventSeverity {
  INFO = 'info',
  WARNING = 'warning',
  CRITICAL = 'critical',
}

export interface SystemEvent {
  type: SystemEventType;
  severity: EventSeverity;
  timestamp: Date;
  source: string;
  payload: Record<string, any>;
}
