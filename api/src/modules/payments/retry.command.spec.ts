import { Command, RetryCommand } from '../../lib/command/retry.command';

describe('RetryCommand', () => {
  it('retries after a temporary failure and succeeds', async () => {
    let calls = 0;

    const command: Command<string> = {
      execute: async () => {
        calls++;

        if (calls < 3) {
          throw new Error('Temporary network error');
        }

        return 'success';
      },
    };

    const retry = new RetryCommand(
      command,
      3,
      0,
      (error) =>
        error instanceof Error &&
        /temporary network error/i.test(error.message),
    );

    await expect(retry.execute()).resolves.toBe('success');
    expect(calls).toBe(3);
  });

  it('stops after reaching the maximum attempts', async () => {
    let calls = 0;
    const error = new Error('Network unavailable');

    const command: Command<string> = {
      execute: async () => {
        calls++;
        throw error;
      },
    };

    const retry = new RetryCommand(command, 3, 0, () => true);

    await expect(retry.execute()).rejects.toBe(error);
    expect(calls).toBe(3);
  });

  it('does not retry when the error is not retryable', async () => {
    let calls = 0;

    const command: Command<string> = {
      execute: async () => {
        calls++;
        throw new Error('Invalid request');
      },
    };

    const retry = new RetryCommand(command, 3, 0);

    await expect(retry.execute()).rejects.toThrow('Invalid request');
    expect(calls).toBe(1);
  });
});