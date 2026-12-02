import { Logger } from '@nestjs/common';
import { CompactConsoleLogger } from './compact-console.logger';

export const applicationLogger = new CompactConsoleLogger();
// Install before AppModule imports so configuration/startup logs use the same format.
Logger.overrideLogger(applicationLogger);
