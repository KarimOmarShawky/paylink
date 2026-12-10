import { BillerExecutor } from './payments.ports';

// Temporary simulation so the flow can be tested end to end:
// a bill reference ending in 0000 is refused by the biller, ending in
// 9999 gets no answer (Unknown, money stays held), anything else completes.
export const simulatedBiller: BillerExecutor = async (payment) => {
  if (payment.bill_reference.endsWith('0000')) return 'failed';
  if (payment.bill_reference.endsWith('9999')) return 'unknown';
  return 'completed';
};
