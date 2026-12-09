import { randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import {
  buildUserAuthorizationSigningPayload,
  createUserAuthorizationRequest,
  DaspKit,
  type UserAuthorizationInput
} from '@smartdooit/dasp-kit';
import {
  USER_AUTHORIZATION_TRIGGERS,
  type DaspAssetTerms,
  type Domain,
  type Payment,
  type UserAuthorizationScope
} from '@smartdooit/sdk';
import {
  DooitOperationError,
  callDooitWithScope,
  daspAuthorizationAcknowledgements,
  requireDaspLifecycleAcknowledgements
} from './dasp-operations.js';
import { privateKeyToAccount } from 'viem/accounts';
import type { Hex, TypedDataDefinition } from 'viem';

export interface CryptoPaymentQuote {
  assetReference: string;
  assetAmount: string;
  fiatCurrency: 'IDR';
  fiatAmount: string;
  rate: {
    numerator: string;
    denominator: string;
    expiresAt: string;
  };
  destinationCommitment: string;
  assetQuoteCommitment: string;
  fundingWallet: string;
}

export interface CryptoDaspConfiguration {
  apiUrl: string;
  apiToken: string;
  chainId: number;
  contractAddress: string;
  rpcUrl: string;
  publicRpcUrl: string;
  networkName: string;
  fundingWindowSeconds: number;
  paymentWindowSeconds: number;
  longStopSeconds: number;
  paymentSignerAddress: string;
  paymentSignerPrivateKey: string;
  assetReleaseWallet: string;
  reorgRiskBearer: string;
  executingPspRef: string;
  gatewayRef: string;
  segregatedAccountRef: string;
}

function isHttpsUrl(value: string | undefined): boolean {
  if (!value) {
    return false;
  }
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

function isHttpsApiBaseUrl(value: string | undefined): boolean {
  if (!value) {
    return false;
  }
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();
    return (
      url.protocol === 'https:' &&
      hostname.includes('.') &&
      isIP(hostname) === 0 &&
      hostname !== 'localhost' &&
      !hostname.endsWith('.localhost') &&
      !hostname.endsWith('.local') &&
      !hostname.endsWith('.internal') &&
      !hostname.endsWith('.flycast') &&
      url.pathname === '/' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

function isCredentialFreePublicRpcUrl(value: string | undefined): boolean {
  if (!value) {
    return false;
  }
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

function getConfiguration(): CryptoDaspConfiguration {
  const configuration = {
    apiUrl: process.env.DOOIT_API_URL?.trim(),
    apiToken: process.env.SMARTDOOIT_API_TOKEN?.trim(),
    chainId: Number(process.env.DOOIT_CHAIN_ID),
    contractAddress: process.env.DOOIT_CONTRACT_ADDRESS?.trim(),
    rpcUrl: process.env.DOOIT_RPC_URL?.trim(),
    publicRpcUrl: process.env.DOOIT_PUBLIC_RPC_URL?.trim(),
    networkName: process.env.DOOIT_NETWORK_NAME?.trim() || 'DOOIT network',
    fundingWindowSeconds: Number(process.env.DOOIT_FUNDING_WINDOW_SECONDS ?? 1800),
    paymentWindowSeconds: Number(process.env.DOOIT_PAYMENT_WINDOW_SECONDS ?? 3600),
    longStopSeconds: Number(process.env.DOOIT_LONG_STOP_SECONDS ?? 86_400),
    paymentSignerAddress: process.env.DOOIT_DASP_PAYMENT_SIGNER_ADDRESS?.trim(),
    paymentSignerPrivateKey: process.env.DOOIT_DASP_PAYMENT_SIGNER_PRIVATE_KEY?.trim(),
    assetReleaseWallet: process.env.DOOIT_DASP_ASSET_RELEASE_WALLET?.trim(),
    reorgRiskBearer: process.env.DOOIT_REORG_RISK_BEARER?.trim(),
    executingPspRef: process.env.DOOIT_EXECUTING_PSP_REF?.trim() || 'PSP',
    gatewayRef: process.env.DOOIT_QRIS_GATEWAY_REF?.trim() || 'QRIS',
    segregatedAccountRef: process.env.SMARTDOOIT_PARTNER_CODE?.trim()
  };

  if (
    !isHttpsApiBaseUrl(configuration.apiUrl) ||
    !configuration.apiToken ||
    !Number.isSafeInteger(configuration.chainId) ||
    configuration.chainId <= 0 ||
    !configuration.contractAddress ||
    !/^0x[0-9a-fA-F]{40}$/.test(configuration.contractAddress) ||
    !isHttpsUrl(configuration.rpcUrl) ||
    !isCredentialFreePublicRpcUrl(configuration.publicRpcUrl) ||
    !Number.isSafeInteger(configuration.fundingWindowSeconds) ||
    configuration.fundingWindowSeconds < 900 ||
    !Number.isSafeInteger(configuration.paymentWindowSeconds) ||
    configuration.paymentWindowSeconds < configuration.fundingWindowSeconds ||
    !Number.isSafeInteger(configuration.longStopSeconds) ||
    configuration.longStopSeconds < configuration.paymentWindowSeconds ||
    !configuration.paymentSignerAddress ||
    !/^0x[0-9a-fA-F]{40}$/.test(configuration.paymentSignerAddress) ||
    !configuration.paymentSignerPrivateKey ||
    !/^0x[0-9a-fA-F]{64}$/.test(configuration.paymentSignerPrivateKey) ||
    !configuration.assetReleaseWallet ||
    !/^0x[0-9a-fA-F]{40}$/.test(configuration.assetReleaseWallet) ||
    !configuration.reorgRiskBearer ||
    !/^0x[0-9a-fA-F]{64}$/.test(configuration.reorgRiskBearer) ||
    !configuration.segregatedAccountRef
  ) {
    throw new DooitOperationError(
      503,
      'DOOIT_DASP_CONFIGURATION_REQUIRED',
      'DOOIT DASP API credentials, active chain settings, and signer configuration must be provided'
    );
  }
  try {
    createDaspPaymentSigner(
      configuration.paymentSignerPrivateKey,
      configuration.paymentSignerAddress
    );
  } catch {
    throw new DooitOperationError(
      503,
      'DOOIT_DASP_PAYMENT_SIGNER_INVALID',
      'The configured DOOIT DASP payment signer key does not match its public address'
    );
  }

  return {
    ...configuration,
    apiUrl: configuration.apiUrl!,
    apiToken: configuration.apiToken,
    contractAddress: configuration.contractAddress!,
    rpcUrl: configuration.rpcUrl!,
    publicRpcUrl: configuration.publicRpcUrl!,
    paymentSignerAddress: configuration.paymentSignerAddress!,
    paymentSignerPrivateKey: configuration.paymentSignerPrivateKey!,
    assetReleaseWallet: configuration.assetReleaseWallet,
    reorgRiskBearer: configuration.reorgRiskBearer,
    segregatedAccountRef: configuration.segregatedAccountRef
  };
}

export function cryptoDaspPublicNetwork() {
  const { chainId, networkName, publicRpcUrl } = getConfiguration();
  return { chainId, name: networkName, rpcUrl: publicRpcUrl };
}

export function createDaspPaymentSigner(
  privateKey: string,
  expectedAddress: string
) {
  if (
    !/^0x[0-9a-fA-F]{64}$/.test(privateKey) ||
    !/^0x[0-9a-fA-F]{40}$/.test(expectedAddress)
  ) {
    throw new DooitOperationError(
      503,
      'DOOIT_DASP_PAYMENT_SIGNER_INVALID',
      'The DOOIT DASP payment signer configuration is invalid'
    );
  }
  const account = privateKeyToAccount(privateKey as Hex);
  if (account.address.toLowerCase() !== expectedAddress.toLowerCase()) {
    throw new DooitOperationError(
      503,
      'DOOIT_DASP_PAYMENT_SIGNER_INVALID',
      'The DOOIT DASP payment signer address does not match its private key'
    );
  }
  return account;
}

export function deriveCryptoDaspExpiries(input: {
  nowSeconds: number;
  fundingWindowSeconds: number;
  paymentWindowSeconds: number;
  longStopSeconds: number;
  registrationExpiresAt: string;
  instructionExpiresAt: string;
}) {
  const uint64Maximum = (1n << 64n) - 1n;
  if (
    !Number.isSafeInteger(input.nowSeconds) ||
    !Number.isSafeInteger(input.fundingWindowSeconds) ||
    !Number.isSafeInteger(input.paymentWindowSeconds) ||
    !Number.isSafeInteger(input.longStopSeconds) ||
    input.nowSeconds <= 0 ||
    input.fundingWindowSeconds <= 0 ||
    input.paymentWindowSeconds <= 0 ||
    input.longStopSeconds <= 0 ||
    BigInt(input.nowSeconds) > uint64Maximum
  ) {
    throw new Error('DOOIT DASP expiry configuration is invalid');
  }
  const now = BigInt(input.nowSeconds);
  const parseDeadline = (value: string, name: string): bigint => {
    if (!/^[1-9]\d*$/.test(value)) {
      throw new Error(`DOOIT ${name} is invalid`);
    }
    const deadline = BigInt(value);
    if (deadline > uint64Maximum || deadline <= now) {
      throw new Error(`DOOIT ${name} has expired or exceeds uint64`);
    }
    return deadline;
  };
  const registrationExpiry = parseDeadline(
    input.registrationExpiresAt,
    'registration expiry'
  );
  const instructionExpiry = parseDeadline(
    input.instructionExpiresAt,
    'instruction expiry'
  );
  const longStopAt = now + BigInt(input.longStopSeconds);
  const paymentExpiresAt = [
    now + BigInt(input.paymentWindowSeconds),
    instructionExpiry,
    longStopAt
  ].reduce((earliest, deadline) => deadline < earliest ? deadline : earliest);
  const fundingExpiresAt = [
    now + BigInt(input.fundingWindowSeconds),
    registrationExpiry,
    instructionExpiry,
    paymentExpiresAt
  ].reduce((earliest, deadline) => deadline < earliest ? deadline : earliest);
  const emergencyExitAt = longStopAt + 300n;

  if (
    fundingExpiresAt <= now ||
    paymentExpiresAt <= fundingExpiresAt ||
    longStopAt < paymentExpiresAt ||
    fundingExpiresAt > uint64Maximum ||
    paymentExpiresAt > uint64Maximum ||
    longStopAt > uint64Maximum ||
    emergencyExitAt > uint64Maximum
  ) {
    throw new Error('DOOIT registration and instruction expiries leave no valid payment window');
  }
  return {
    fundingExpiresAt: fundingExpiresAt.toString(),
    paymentExpiresAt: paymentExpiresAt.toString(),
    longStopAt: longStopAt.toString(),
    emergencyExitAt: emergencyExitAt.toString()
  };
}

export async function signDaspUserAuthorization(input: {
  authorization: UserAuthorizationInput;
  domain: Domain;
  privateKey: string;
  expectedAddress: string;
}) {
  const signer = createDaspPaymentSigner(
    input.privateKey,
    input.expectedAddress
  );
  const payload = buildUserAuthorizationSigningPayload(
    input.authorization,
    input.domain
  );
  const signature = await signer.signTypedData(
    payload.typedData as unknown as TypedDataDefinition
  );
  return { payload, signature };
}

export function createCryptoDaspTerms(input: {
  quote: CryptoPaymentQuote;
  email: string;
  registrationExpiresAt: string;
  instructionExpiresAt: string;
  nowSeconds?: number;
}): DaspAssetTerms {
  const configuration = getConfiguration();
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const expiries = deriveCryptoDaspExpiries({
    nowSeconds: now,
    fundingWindowSeconds: configuration.fundingWindowSeconds,
    paymentWindowSeconds: configuration.paymentWindowSeconds,
    longStopSeconds: configuration.longStopSeconds,
    registrationExpiresAt: input.registrationExpiresAt,
    instructionExpiresAt: input.instructionExpiresAt
  });
  const {
    fundingExpiresAt,
    paymentExpiresAt,
    longStopAt,
    emergencyExitAt
  } = expiries;
  const scopeNonce = BigInt(`0x${randomBytes(32).toString('hex')}`);
  const amount = input.quote.fiatAmount;
  if (
    configuration.paymentSignerAddress.toLowerCase() ===
    input.quote.fundingWallet.toLowerCase()
  ) {
    throw new Error('DOOIT DASP payment signer must differ from the funding wallet');
  }

  return {
    assetAmount: input.quote.assetAmount,
    rate: input.quote.rate,
    fundingWallet: input.quote.fundingWallet,
    userAuthorizationSigner: configuration.paymentSignerAddress,
    assetReleaseRecipient: configuration.assetReleaseWallet,
    refundRecipient: input.quote.fundingWallet,
    reorgRiskBearer: configuration.reorgRiskBearer,
    fundingExpiresAt,
    paymentExpiresAt,
    longStopAt,
    emergencyExitAt,
    authorizationScopes: [
      {
        scope: 'WITHDRAWAL',
        recipient: configuration.executingPspRef,
        destination: input.email,
        amount,
        trigger: USER_AUTHORIZATION_TRIGGERS.WITHDRAWAL,
        expiry: longStopAt,
        nonce: scopeNonce.toString()
      },
      {
        scope: 'PAYOUT',
        recipient: configuration.gatewayRef,
        destination: input.quote.destinationCommitment,
        amount,
        trigger: USER_AUTHORIZATION_TRIGGERS.PAYOUT,
        expiry: longStopAt,
        nonce: (scopeNonce + 1n).toString()
      },
      {
        scope: 'PAYBACK',
        recipient: configuration.segregatedAccountRef,
        destination: configuration.segregatedAccountRef,
        amount,
        trigger: USER_AUTHORIZATION_TRIGGERS.PAYBACK,
        expiry: emergencyExitAt,
        nonce: (scopeNonce + 2n).toString()
      }
    ] satisfies UserAuthorizationScope[]
  };
}

export function createDaspKit(): DaspKit {
  const configuration = getConfiguration();
  return new DaspKit({
    baseUrl: configuration.apiUrl,
    token: configuration.apiToken
  });
}

export async function completeCryptoAssetTerms(input: {
  paymentId: string;
  idempotencyKey: string;
  terms: DaspAssetTerms;
  payment: Payment;
}) {
  const kit = createDaspKit();
  const payment = await callDooitWithScope(
    'payments:create',
    () => kit.completeAssetTerms(
      input.paymentId,
      input.terms,
      input.idempotencyKey
    )
  );
  const termsDigest = payment.userAuthorizationTermsDigest;
  const chain = input.payment.chain;
  if (!termsDigest || !chain) {
    throw new Error('DOOIT did not return authorization terms and chain configuration');
  }
  const configuration = getConfiguration();
  if (
    Number(chain.chainId) !== configuration.chainId ||
    chain.contractAddress.toLowerCase() !== configuration.contractAddress.toLowerCase()
  ) {
    throw new Error('DOOIT payment chain does not match the configured receipt-verification chain');
  }
  const signedAuthorization = await signDaspUserAuthorization({
    authorization: {
      paymentId: input.paymentId,
      termsDigest,
      scopes: input.terms.authorizationScopes
    },
    domain: {
      chainId: BigInt(chain.chainId),
      verifyingContract: chain.contractAddress as `0x${string}`
    },
    privateKey: configuration.paymentSignerPrivateKey,
    expectedAddress: configuration.paymentSignerAddress
  });
  const request = createUserAuthorizationRequest(
    signedAuthorization.payload.authorization,
    signedAuthorization.signature
  );
  await callDooitWithScope(
    'payments:create',
    () => kit.submitCustomerAuthorization(
      input.paymentId,
      request,
      `${input.idempotencyKey}:user-authorization`
    )
  );
  const fundingAuthorization = await callDooitWithScope(
    'funding:request_authorization',
    () => kit.requestFundingAuthorization(
      input.paymentId,
      `${input.idempotencyKey}:funding-authorization`
    )
  );
  if (
    Number(fundingAuthorization.chainId) !== configuration.chainId ||
    fundingAuthorization.contractAddress.toLowerCase() !==
      configuration.contractAddress.toLowerCase()
  ) {
    throw new Error('DOOIT funding authorization does not match the configured chain and contract');
  }
  await requireDaspLifecycleAcknowledgements(
    kit,
    input.paymentId,
    daspAuthorizationAcknowledgements
  );
  return { payment, fundingAuthorization };
}

export function cryptoDaspConfiguration(): CryptoDaspConfiguration {
  return getConfiguration();
}
