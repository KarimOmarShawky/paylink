import { BillerAdapter, BillerIntegrationCode } from './integration.types';
import { BillerIntegrationError } from './integration.errors';

export class BillerAdapterRegistry {
  private readonly adapters = new Map<BillerIntegrationCode, BillerAdapter>();

  register(adapter: BillerAdapter): void {
    if (this.adapters.has(adapter.code)) {
      throw new BillerIntegrationError(`Adapter already registered: ${adapter.code}`, 'DUPLICATE_ADAPTER');
    }
    this.adapters.set(adapter.code, adapter);
  }

  get(code: BillerIntegrationCode): BillerAdapter {
    const adapter = this.adapters.get(code);
    if (!adapter) throw new BillerIntegrationError(`No adapter registered for ${code}`, 'ADAPTER_NOT_FOUND');
    return adapter;
  }

  has(code: BillerIntegrationCode): boolean {
    return this.adapters.has(code);
  }
}
