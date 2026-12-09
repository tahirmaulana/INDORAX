import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { getAddress, parseAbi } from 'viem';
import type { Address, Hex } from 'viem';
import { DaspKit } from '@smartdooit/dasp-kit';
import {
  PartnerApiError,
  PartnerClient,
  recoverLogHeadSigner,
  verifyEventChain,
  type Domain,
  type Payment,
  type PaymentEvent,
  type PaymentLogHead,
  type SandboxFixtureRequest
} from '@smartdooit/sdk';

const eventPageLimit = 100;
const maximumEventPages = 100;
const policySignerAbi = parseAbi([
  'function policySigner(bytes32 version) view returns (address)'
]);
type EventHistoryClient = Pick<DaspKit, 'listPaymentEvents'> &
  Partial<Pick<DaspKit, 'getPayment'>>;
type EventHeadVerifier = (
  paymentId: string,
  head: PaymentLogHead
) => Promise<void>;

export const daspAuthorizationAcknowledgements = [
  'payment.created',
  'payment.asset_terms_completed',
  'payment.user_authorized'
] as const;
export const daspLockAcknowledgements = [
  ...daspAuthorizationAcknowledgements,
  'payment.locked'
] as const;
export const daspResolutionAcknowledgements = [
  ...daspLockAcknowledgements,
  'payment.fiat_held',
  'payment.fact.accepted',
  'payment.resolved'
] as const;
export const daspResolutionClaimableAcknowledgements = [
  ...daspLockAcknowledgements,
  'payment.fiat_held',
  'payment.fact.accepted',
  'payment.claimable',
  'payment.resolved'
] as const;
export const daspRefundAcknowledgements = [
  ...daspLockAcknowledgements,
  'payment.resolved'
] as const;
export const daspRefundClaimableAcknowledgements = [
  ...daspLockAcknowledgements,
  'payment.claimable',
  'payment.resolved'
] as const;
const credentialScopes = new Set([
  'credentials:manage',
  'payments:create',
  'payments:read',
  'funding:request_authorization',
  'webhooks:manage',
  'sandbox:simulate'
]);

export class DooitOperationError extends Error {
  constructor(
    public readonly statusCode: 400 | 403 | 404 | 409 | 503,
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}

export async function callDooitWithScope<T>(
  scope: string,
  operation: () => Promise<T>
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (
      error instanceof PartnerApiError &&
      (error.status === 403 ||
        (error.status === 422 && error.problem?.code === 'scope_not_permitted'))
    ) {
      const code =
        typeof error.problem?.code === 'string'
          ? error.problem.code
          : 'DOOIT_SCOPE_OR_CAPABILITY_REQUIRED';
      throw new DooitOperationError(
        403,
        code,
        code === 'capability_not_granted' || code === 'scope_not_permitted'
          ? `DOOIT requires an active partner capability for ${scope}; this protocol prerequisite cannot be bypassed`
          : `The DOOIT credential requires the ${scope} scope`
      );
    }
    throw error;
  }
}

function getApiBaseUrl(): string {
  const configured = process.env.DOOIT_API_URL?.trim();
  if (!configured) {
    throw new DooitOperationError(
      503,
      'DOOIT_API_URL_REQUIRED',
      'DOOIT_API_URL must be configured for partner operations'
    );
  }

  try {
    const url = new URL(configured);
    const hostname = url.hostname.toLowerCase();
    if (
      url.protocol !== 'https:' ||
      !hostname.includes('.') ||
      isIP(hostname) !== 0 ||
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal') ||
      hostname.endsWith('.flycast') ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash
    ) {
      throw new Error('invalid URL');
    }
    return url.toString().replace(/\/$/, '');
  } catch {
    throw new DooitOperationError(
      503,
      'DOOIT_API_URL_INVALID',
      'DOOIT_API_URL must be a public HTTPS API base URL without a path or credentials'
    );
  }
}

function requireToken(environmentName: string): string {
  const token = process.env[environmentName]?.trim();
  if (!token) {
    throw new DooitOperationError(
      503,
      `${environmentName}_REQUIRED`,
      `${environmentName} must be configured for this DOOIT operation`
    );
  }
  return token;
}

export function createDooitAdminKit(token?: string): DaspKit {
  return new DaspKit({
    baseUrl: getApiBaseUrl(),
    token: token ?? requireToken('SMARTDOOIT_API_TOKEN')
  });
}

export async function listDaspPaymentEvents(
  client: EventHistoryClient,
  paymentId: string,
  eventHeadVerifier?: EventHeadVerifier
): Promise<PaymentEvent[]> {
  const events: PaymentEvent[] = [];
  const eventIds = new Set<string>();
  const cursors = new Set<string>();
  let previous: { seq: string; eventHash: string } | null = null;
  let headContext: Promise<{ domain: Domain; policySigner: Address }> | undefined;
  let cursor: string | undefined;

  const verifyHead: EventHeadVerifier = eventHeadVerifier ?? (async (requestedPaymentId, head) => {
    if (!client.getPayment) {
      throw new DooitOperationError(
        503,
        'DOOIT_PAYMENT_REQUIRED_FOR_HEAD',
        'DOOIT payment details are required to verify the signed event head'
      );
    }
    headContext ??= callDooitWithScope(
      'payments:read',
      () => client.getPayment!(requestedPaymentId)
    ).then((payment) => resolvePaymentLogHeadContext(payment, requestedPaymentId));
    const context = await headContext;
    await verifyDooitPaymentLogHead(
      requestedPaymentId,
      head,
      context.domain,
      context.policySigner
    );
  });

  for (let pageCount = 0; pageCount < maximumEventPages; pageCount += 1) {
    const page = await callDooitWithScope(
      'payments:read',
      () => client.listPaymentEvents(paymentId, {
        ...(cursor === undefined ? {} : { cursor }),
        limit: eventPageLimit
      })
    );
    if (!Array.isArray(page.data)) {
      throw new DooitOperationError(
        503,
        'DOOIT_EVENT_HISTORY_INVALID',
        'DOOIT payment event history returned an invalid response'
      );
    }
    const verified = verifyEventChain(paymentId, page.data, previous);
    if (!verified.ok) {
      throw new DooitOperationError(
        503,
        'DOOIT_EVENT_CHAIN_INVALID',
        `DOOIT payment event history failed verification: ${verified.reason}`
      );
    }
    previous = verified.head ?? previous;
    if (page.head) {
      await verifyHead(paymentId, page.head);
      if (previous) {
        const signedHeadSequence = BigInt(page.head.seq);
        const verifiedSequence = BigInt(previous.seq);
        if (signedHeadSequence < verifiedSequence) {
          throw new DooitOperationError(
            503,
            'DOOIT_EVENT_HEAD_INVALID',
            'DOOIT payment event head is behind the verified event history'
          );
        }
        if (
          page.nextCursor === null &&
          (page.head.seq !== previous.seq ||
            page.head.eventHash.toLowerCase() !== previous.eventHash.toLowerCase())
        ) {
          throw new DooitOperationError(
            503,
            'DOOIT_EVENT_HEAD_MISMATCH',
            'DOOIT payment event head does not match the verified event history'
          );
        }
      } else if (page.nextCursor === null) {
        throw new DooitOperationError(
          503,
          'DOOIT_EVENT_HEAD_INVALID',
          'DOOIT returned an event head without a verifiable event chain'
        );
      }
    }
    for (const event of page.data) {
      if (
        typeof event.eventId !== 'string' ||
        typeof event.eventType !== 'string' ||
        eventIds.has(event.eventId)
      ) {
        throw new DooitOperationError(
          503,
          'DOOIT_EVENT_HISTORY_INVALID',
          'DOOIT payment event history contains an invalid or repeated event'
        );
      }
      eventIds.add(event.eventId);
      events.push(event);
    }
    if (page.nextCursor === null) {
      return events;
    }
    if (
      typeof page.nextCursor !== 'string' ||
      cursors.has(page.nextCursor) ||
      page.nextCursor === cursor
    ) {
      throw new DooitOperationError(
        503,
        'DOOIT_EVENT_HISTORY_INVALID',
        'DOOIT payment event history returned an invalid cursor'
      );
    }
    cursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }
  throw new DooitOperationError(
    503,
    'DOOIT_EVENT_HISTORY_TOO_LARGE',
    'DOOIT payment event history exceeds the supported page limit'
  );
}

async function resolvePaymentLogHeadContext(
  payment: Payment,
  requestedPaymentId: string
): Promise<{ domain: Domain; policySigner: Address }> {
  const { cryptoDaspConfiguration } = await import('./dasp.js');
  const configuration = cryptoDaspConfiguration();
  if (!payment || typeof payment.paymentId !== 'string') {
    throw new DooitOperationError(
      503,
      'DOOIT_PAYMENT_POLICY_UNAVAILABLE',
      'DOOIT returned invalid payment details for event head verification'
    );
  }
  const terms = payment.protocolTermsEnvelope?.terms;
  const chain = payment.chain;
  const policyVersion = terms?.smartDOOITAuthorizationPolicyVersion;
  if (
    !terms ||
    !chain ||
    !/^0x[0-9a-fA-F]{64}$/.test(policyVersion ?? '') ||
    payment.paymentId.toLowerCase() !== requestedPaymentId.toLowerCase() ||
    terms.chainId !== String(configuration.chainId) ||
    chain.chainId !== String(configuration.chainId) ||
    typeof terms.contractAddress !== 'string' ||
    typeof chain.contractAddress !== 'string' ||
    terms.contractAddress.toLowerCase() !== configuration.contractAddress.toLowerCase() ||
    chain.contractAddress.toLowerCase() !== configuration.contractAddress.toLowerCase()
  ) {
    throw new DooitOperationError(
      503,
      'DOOIT_PAYMENT_POLICY_UNAVAILABLE',
      'DOOIT payment policy and chain configuration are required to verify the signed event head'
    );
  }

  const domain: Domain = {
    chainId: BigInt(configuration.chainId),
    verifyingContract: getAddress(configuration.contractAddress)
  };
  try {
    const { getDooitPublicClient } = await import('../blockchain/dooitClient.js');
    const publicClient = getDooitPublicClient();
    if (BigInt(await publicClient.getChainId()) !== domain.chainId) {
      throw new Error('RPC chain ID does not match the configured DOOIT chain');
    }
    const policySigner = await publicClient.readContract({
      address: domain.verifyingContract,
      abi: policySignerAbi,
      functionName: 'policySigner',
      args: [policyVersion as Hex]
    });
    return { domain, policySigner };
  } catch (error) {
    throw new DooitOperationError(
      503,
      'DOOIT_POLICY_SIGNER_UNAVAILABLE',
      `The configured DOOIT contract policy signer could not be verified: ${
        error instanceof Error ? error.message : 'unknown RPC error'
      }`
    );
  }
}

export async function verifyDooitPaymentLogHead(
  paymentId: string,
  head: PaymentLogHead,
  domain: Domain,
  expectedPolicySigner: Address
): Promise<void> {
  if (
    !/^0x[0-9a-fA-F]{64}$/.test(paymentId) ||
    !/^0x[0-9a-fA-F]{64}$/.test(head.paymentId) ||
    head.paymentId.toLowerCase() !== paymentId.toLowerCase() ||
    !/^0x[0-9a-fA-F]{64}$/.test(head.eventHash) ||
    !/^[1-9][0-9]*$/.test(head.seq) ||
    !/^[0-9]+$/.test(head.issuedAt) ||
    !/^0x[0-9a-fA-F]{130}$/.test(head.signature)
  ) {
    throw new DooitOperationError(
      503,
      'DOOIT_EVENT_HEAD_INVALID',
      'DOOIT returned an invalid signed payment event head'
    );
  }
  let recoveredSigner: Address;
  try {
    recoveredSigner = await recoverLogHeadSigner(
      {
        paymentId: head.paymentId,
        seq: head.seq,
        eventHash: head.eventHash,
        issuedAt: head.issuedAt
      },
      head.signature as Hex,
      domain
    );
  } catch {
    throw new DooitOperationError(
      503,
      'DOOIT_EVENT_HEAD_SIGNATURE_INVALID',
      'DOOIT payment event head signature could not be verified'
    );
  }
  if (recoveredSigner.toLowerCase() !== expectedPolicySigner.toLowerCase()) {
    throw new DooitOperationError(
      503,
      'DOOIT_EVENT_HEAD_SIGNER_INVALID',
      'DOOIT payment event head was not signed by the configured policy signer'
    );
  }
}

export async function requireDaspLifecycleAcknowledgements(
  client: EventHistoryClient,
  paymentId: string,
  requiredEvents: readonly string[],
  eventHeadVerifier?: EventHeadVerifier
): Promise<PaymentEvent[]> {
  const events = await listDaspPaymentEvents(client, paymentId, eventHeadVerifier);
  let matched = 0;
  for (const event of events) {
    if (event.eventType === requiredEvents[matched]) {
      matched += 1;
      if (matched === requiredEvents.length) {
        return events;
      }
    }
  }
  throw new DooitOperationError(
    503,
    'DOOIT_LIFECYCLE_ACKNOWLEDGEMENT_MISSING',
    `DOOIT lifecycle acknowledgements are incomplete: expected ${requiredEvents.join(' -> ')}`
  );
}

function requireCredentialManagementToken(): string {
  const token = requireToken('SMARTDOOIT_API_TOKEN');
  if (!/^[^.\\s]+\\.[^\\s]+$/.test(token)) {
    throw new DooitOperationError(
      503,
      'DOOIT_CREDENTIALS_TOKEN_INVALID',
      'SMARTDOOIT_API_TOKEN must be a partner credential'
    );
  }
  return token;
}

export interface DooitCredentialInput {
  label: string;
  scopes: string[];
  expiresAt?: string;
}

export function validateDooitCredentialInput(
  value: unknown,
  nowSeconds = Math.floor(Date.now() / 1000)
): DooitCredentialInput {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value)
  ) {
    throw new DooitOperationError(400, 'INVALID_CREDENTIAL_REQUEST', 'A JSON object is required');
  }
  const body = value as Record<string, unknown>;
  if (
    Object.keys(body).some((key) => !['label', 'scopes', 'expiresAt'].includes(key)) ||
    typeof body.label !== 'string' ||
    body.label.trim().length === 0 ||
    body.label.length > 80 ||
    !Array.isArray(body.scopes) ||
    body.scopes.length === 0 ||
    body.scopes.some(
      (scope) => typeof scope !== 'string' || !credentialScopes.has(scope)
    ) ||
    new Set(body.scopes).size !== body.scopes.length
  ) {
    throw new DooitOperationError(
      400,
      'INVALID_CREDENTIAL_REQUEST',
      'label and unique supported DASP scopes are required'
    );
  }

  const input: DooitCredentialInput = {
    label: body.label.trim(),
    scopes: body.scopes as string[]
  };
  if (body.expiresAt !== undefined) {
    if (
      typeof body.expiresAt !== 'string' ||
      !/^(0|[1-9][0-9]*)$/.test(body.expiresAt) ||
      BigInt(body.expiresAt) <= BigInt(nowSeconds) ||
      BigInt(body.expiresAt) > 8_640_000_000_000n
    ) {
      throw new DooitOperationError(
        400,
        'INVALID_CREDENTIAL_EXPIRY',
        'expiresAt must be a future Unix timestamp string'
      );
    }
    input.expiresAt = body.expiresAt;
  }
  return input;
}

async function requestDooitCredentialApi<T>(
  path: string,
  method: 'GET' | 'POST',
  body?: unknown
): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    let response: Response;
    try {
      response = await fetch(`${getApiBaseUrl()}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${requireCredentialManagementToken()}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: controller.signal,
        redirect: 'manual'
      });
    } catch (error) {
      if (error instanceof DooitOperationError) {
        throw error;
      }
      throw new DooitOperationError(
        503,
        'DOOIT_CREDENTIALS_API_UNAVAILABLE',
        'DOOIT credential management API is unavailable'
      );
    }
    if (!response.ok) {
      let code = 'DOOIT_CREDENTIALS_API_ERROR';
      try {
        const problem = await response.json() as { code?: unknown };
        if (typeof problem.code === 'string') {
          code = problem.code;
        }
      } catch {
        // Keep the response error generic if the partner returned no problem body.
      }
      const isScopeFailure =
        (response.status === 403 || code === 'scope_not_permitted') &&
        (code === 'insufficient_scope' ||
          code === 'capability_not_granted' ||
          code === 'scope_not_permitted');
      throw new DooitOperationError(
        isScopeFailure
          ? 403
          : response.status === 404
            ? 404
            : 503,
        code,
        isScopeFailure
          ? 'DOOIT requires an active credentials:manage scope and partner capability; this protocol prerequisite cannot be bypassed here'
          : `DOOIT credential management request failed (${response.status})`
      );
    }
    return await response.json() as T;
  } finally {
    clearTimeout(timeout);
  }
}

function withoutSecret(value: unknown): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return value;
  }
  const { secret: _secret, token: _token, ...metadata } =
    value as Record<string, unknown>;
  return metadata;
}

export async function listDooitCredentials(): Promise<{ data: unknown[] }> {
  const response = await requestDooitCredentialApi<{ data?: unknown }>(
    '/v1/credentials',
    'GET'
  );
  if (!Array.isArray(response.data)) {
    throw new DooitOperationError(
      503,
      'DOOIT_CREDENTIALS_RESPONSE_INVALID',
      'DOOIT returned an invalid credentials list'
    );
  }
  return { data: response.data.map(withoutSecret) };
}

export async function createDooitCredential(
  input: DooitCredentialInput
): Promise<{ credential: unknown; secret: string }> {
  const response = await requestDooitCredentialApi<{
    credential?: unknown;
    secret?: unknown;
  }>('/v1/credentials', 'POST', input);
  if (
    response.credential === null ||
    typeof response.credential !== 'object' ||
    Array.isArray(response.credential) ||
    typeof response.secret !== 'string' ||
    response.secret.length === 0
  ) {
    throw new DooitOperationError(
      503,
      'DOOIT_CREDENTIALS_RESPONSE_INVALID',
      'DOOIT did not return credential metadata and its one-time secret'
    );
  }
  return {
    credential: withoutSecret(response.credential),
    secret: response.secret
  };
}

export async function revokeDooitCredential(
  credentialId: string
): Promise<{ credential: unknown }> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(credentialId)) {
    throw new DooitOperationError(400, 'INVALID_CREDENTIAL_ID', 'credentialId must be a UUID');
  }
  const response = await requestDooitCredentialApi<{ credential?: unknown }>(
    `/v1/credentials/${encodeURIComponent(credentialId)}/revoke`,
    'POST'
  );
  if (
    response.credential === null ||
    typeof response.credential !== 'object' ||
    Array.isArray(response.credential)
  ) {
    throw new DooitOperationError(
      503,
      'DOOIT_CREDENTIALS_RESPONSE_INVALID',
      'DOOIT returned an invalid revoked credential'
    );
  }
  return { credential: withoutSecret(response.credential) };
}

export function createDooitSandboxClient(): PartnerClient {
  const enabled = process.env.DOOIT_ENABLE_SANDBOX_FIXTURES?.trim() === 'true';
  if (!enabled) {
    throw new DooitOperationError(
      503,
      'DOOIT_SANDBOX_FIXTURES_DISABLED',
      'DOOIT sandbox fixtures are disabled; enable only in an isolated operator/test environment'
    );
  }
  return new PartnerClient({
    baseUrl: getApiBaseUrl(),
    token: requireToken('SMARTDOOIT_API_TOKEN')
  });
}

export async function runDooitSandboxFixture(
  paymentId: string,
  scenario: SandboxFixtureRequest['scenario']
) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(paymentId)) {
    throw new DooitOperationError(400, 'INVALID_PAYMENT_ID', 'paymentId must be bytes32');
  }
  try {
    return await createDooitSandboxClient().runSandboxFixture(
      paymentId,
      { scenario },
      `indorax-fixture:${randomUUID()}`
    );
  } catch (error) {
    if (error instanceof DooitOperationError) {
      throw error;
    }
    if (error instanceof PartnerApiError && error.status === 403) {
      const code = error.problem?.code;
      if (code === 'insufficient_scope' || code === 'capability_not_granted') {
        throw new DooitOperationError(
          403,
          typeof code === 'string' ? code : 'fixture_capability_required',
          'DOOIT sandbox fixtures require both the sandbox:simulate scope and an active SANDBOX_FIXTURES capability; the protocol prerequisite cannot be bypassed'
        );
      }
    }
    throw error;
  }
}

export function getDooitWebhookManagementKit(): DaspKit {
  return createDooitAdminKit();
}
