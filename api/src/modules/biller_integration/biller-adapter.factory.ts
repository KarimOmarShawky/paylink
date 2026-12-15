import { BillerAdapter } from './integration.types';
import { BillerAdapterRegistry } from './biller-adapter.registry';

export class BillerAdapterFactory {
  constructor(private readonly registry: BillerAdapterRegistry) {}

  getAdapter(code: Parameters<BillerAdapterRegistry['get']>[0]): BillerAdapter {
    return this.registry.get(code);
  }
}
