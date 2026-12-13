
export interface Command<TResult> {
  execute(): Promise<TResult>;
}

export class RetryCommand<TResult> implements Command<TResult> {
  constructor(
    private readonly command: Command<TResult>,
    private readonly maxAttempts = 3,
    private readonly delayMs = 100,
    private readonly shouldRetry: (error: unknown) => boolean = () => false,
  ) {
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
      throw new Error('maxAttempts must be at least 1');
    }

    if (!Number.isFinite(delayMs) || delayMs < 0) {
      throw new Error('delayMs cannot be negative');
    }
  }

  async execute(): Promise<TResult> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.command.execute();
      } catch (error) {
        if (
          attempt >= this.maxAttempts ||
          !this.shouldRetry(error)
        ) {
          throw error;
        }

        await new Promise<void>((resolve) =>
          setTimeout(resolve, this.delayMs),
        );
      }
    }
  }
}
