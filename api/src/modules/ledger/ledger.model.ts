export enum LedgerEntryType {
  TopUp = 'topup',
  Hold = 'hold',
  Charge = 'charge',
  Release = 'release',
  Refund = 'refund',
  Fee = 'fee',
  Commission = 'commission',
}

export enum BalanceBucket {
  Available = 'available',
  Held = 'held',
}

export interface LedgerEntry {
  id: string;
  wallet_id: string;
  type: LedgerEntryType;
  bucket: BalanceBucket;
  amount: string;
  reference: string | null;
  created_at: Date;
}

export interface WalletBalance {
  available: string;
  held: string;
}
