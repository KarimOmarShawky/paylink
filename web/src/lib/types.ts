export type Role = 'customer' | 'agent' | 'support' | 'admin';
export interface User { id: string; nationalId?: string; fullName: string; phoneNumber?: string; email: string; role: Role; verificationLevel?: string; status?: string; createdAt?: string }
export interface Balance { available: string; held: string }
export interface LedgerEntry { id: string; type: string; bucket: string; amount: string; reference?: string | null; createdAt: string }
export interface Payment { id: string; reference: string; userId: string; billerCode: string; serviceCode: string; billReference: string; amount: string; feeAmount: string; totalAmount: string; status: string; failureReason?: string | null; balance?: Balance; createdAt: string; history?: Array<{ fromStatus?: string | null; toStatus: string; reason?: string | null; createdAt: string }> }
export interface Limits { minAmount: string; maxAmount: string; basicDailyLimit: string; verifiedDailyLimit: string; updatedAt?: string }
export interface Refund { id: string; paymentId: string; userId: string; amount: string; status: string; reason?: string | null; rejectionReason?: string | null; createdAt: string }
export type JsonRecord = Record<string, unknown>;
