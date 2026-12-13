import { BillerExecutor, BillerStatusQuery } from './payments.ports';

// Temporary simulation so the flow can be tested end to end:
// a bill reference ending in 0000 is refused by the biller, ending in
// 9999 gets no answer (Unknown, money stays held), anything else completes.
export const simulatedBiller: BillerExecutor = async (payment) => {
  if (payment.bill_reference.endsWith('0000')) return 'failed';
  if (payment.bill_reference.endsWith('9999')) return 'unknown';
  return 'completed';
};

// Simulated status re-query: a 9999 reference never gets an answer, so
// it stays Unknown through the whole 1/5/15 minute schedule and then
// waits for reconciliation, exactly like the brief requires.
export const simulatedBillerStatusQuery: BillerStatusQuery = async (
  payment,
) => {
  if (payment.bill_reference.endsWith('0000')) return 'failed';
  if (payment.bill_reference.endsWith('9999')) return 'unknown';
  return 'completed';
};
