type LogLevel = 'error' | 'debug' | 'info';
type MetaData = Record<string, unknown>;

class Logger {
  private static instance: Logger;

  private constructor() {}

  static getInstance(): Logger {
    if (!Logger.instance) {
      Logger.instance = new Logger();
    }
    return Logger.instance;
  }

  log(level: LogLevel, message: string | Error, metaData: MetaData = {}): void {
    const messageObj: Record<string, unknown> = {
      level,
      message: message instanceof Error ? message.message : message,
      timestamp: Date.now().toString(),
      ...(message instanceof Error && {
        name: message.name,
        stack: message.stack,
      }),
      ...metaData,
    };
    console.log(JSON.stringify(messageObj) + '\n');
  }

  error(message: string | Error, metaData: MetaData = {}): void {
    this.log('error', message, metaData);
  }

  debug(message: string | Error, metaData: MetaData = {}): void {
    this.log('debug', message, metaData);
  }

  info(message: string | Error, metaData: MetaData = {}): void {
    this.log('info', message, metaData);
  }
}

export const logger = Logger.getInstance();
