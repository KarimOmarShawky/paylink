import { BillerAdapterRegistry } from './biller-adapter.registry';
import { BillerAdapterFactory } from './biller-adapter.factory';
import { ElectroCoAdapter } from './adapters/electroco.adapter';
import { AquaCoAdapter } from './adapters/aquaco.adapter';
import { TopUpNetAdapter } from './adapters/topupnet.adapter';

import { BillerIntegrationConfig, loadBillerIntegrationConfig } from './integration.config';
import {
  BillerExecutor,
  BillerStatusQuery,
  createBillerExecutor,
  createBillerStatusQuery,
} from './biller-executor';

export function createBillerAdapterFactory(
  config: BillerIntegrationConfig = loadBillerIntegrationConfig(),
): BillerAdapterFactory {
  const registry = new BillerAdapterRegistry();
  registry.register(new ElectroCoAdapter(config.electroCoBaseUrl, config.electroCoHmacSecret, config.timeoutMs));
  registry.register(new AquaCoAdapter(config.aquaCoBaseUrl, config.aquaCoSoapAction, config.timeoutMs));
  registry.register(new TopUpNetAdapter(config.topUpNetBaseUrl, config.topUpNetCallbackUrl, config.timeoutMs));
  return new BillerAdapterFactory(registry);
}

export * from './integration.types';
export * from './integration.errors';
export * from './money';
export * from './integration.config';
export * from './biller-adapter.factory';
export * from './biller-adapter.registry';

/** Executor wired from environment config, ready to inject into
 *  PaymentsService instead of the simulated biller. */
export function createDefaultBillerExecutor(
  config: BillerIntegrationConfig = loadBillerIntegrationConfig(),
): BillerExecutor {
  return createBillerExecutor(createBillerAdapterFactory(config));
}

/** Status re-query wired from environment config (FR-13). */
export function createDefaultBillerStatusQuery(
  config: BillerIntegrationConfig = loadBillerIntegrationConfig(),
): BillerStatusQuery {
  return createBillerStatusQuery(createBillerAdapterFactory(config));
}

export * from './biller-executor';
