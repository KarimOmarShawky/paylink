import { logger } from '../../lib/logger/logger';
import { PAYMENT_CONFIG, PaymentConfig } from './payments.config';
import { PaymentsService } from './payments.service';

// Periodic sweep that (1) recovers payments stuck in
// sent_to_biller/funds_held into Unknown and (2) re-queries Unknown
// payments after 1, 5 and 15 minutes. Without this, a process death
// between the hold transaction and the settle transaction would
// strand the customer's held money forever (hard case 2).
// Returns a stop function; disabled in tests via configuration.
export function startPaymentRecoveryScheduler(
  paymentsService: PaymentsService,
  config: PaymentConfig = PAYMENT_CONFIG,
): () => void {
  if (!config.recoverySchedulerEnabled) {
    return () => undefined;
  }

  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    paymentsService
      .runRecoverySweep()
      .then(({ recovered, requeried }) => {
        if (recovered > 0 || requeried > 0) {
          logger.info('Payment recovery sweep', { recovered, requeried });
        }
      })
      .catch((error: unknown) => {
        logger.error(
          error instanceof Error ? error : new Error(String(error)),
          {},
        );
      })
      .finally(() => {
        running = false;
      });
  }, config.recoverySweepIntervalMs);
  timer.unref();

  return () => clearInterval(timer);
}
