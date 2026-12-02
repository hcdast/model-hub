import { ConsoleLogger, LogLevel } from '@nestjs/common';

/** Compact headers only; Nest still handles log levels, colors, objects and stacks. */
export class CompactConsoleLogger extends ConsoleLogger {
  protected getTimestamp(): string {
    const now = new Date();
    const pad = (value: number) => String(value).padStart(2, '0');
    return `${now.getFullYear()}/${pad(now.getMonth() + 1)}/${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  }

  protected formatContext(context: string): string {
    return context === 'HTTP' ? '' : super.formatContext(context);
  }

  protected formatMessage(
    logLevel: LogLevel,
    message: unknown,
    _pidMessage: string,
    _formattedLogLevel: string,
    contextMessage: string,
    _timestampDiff: string,
  ): string {
    const level = this.colorize(logLevel.toUpperCase(), logLevel);
    return `${this.getTimestamp()} ${level} ${contextMessage}${this.stringifyMessage(message, logLevel)}\n`;
  }
}
