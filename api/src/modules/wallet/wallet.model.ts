export enum TopUpMethod {
  Card = 'card',
  AgentCash = 'agent_cash',
}

export interface Wallet {
  id: string;
  user_id: string;
  created_at: Date;
  updated_at: Date;
}
