import { serve } from 'https://deno.land/std@0.177.0/http/server.ts'
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.7.1'

// Server-to-server only. Browser CORS is intentionally not supported.
const jsonHeaders = {
  'Content-Type': 'application/json',
}

interface PaymentRecord {
  id: string
  lawyer_id: string
  lawyer_amount: number
  currency: string | null
}

interface PayoutGroup {
  lawyerId: string
  totalAmount: number
  currency: string
  paymentIds: string[]
  paymentAmounts: number[]
}

interface PayoutResult {
  lawyerId: string
  status: 'completed' | 'skipped' | 'failed' | 'reconciliation_required'
  reason?: string
  reference?: string
}

interface ClaimPayment {
  id: string
  lawyer_id: string
  lawyer_amount: number
  currency: string | null
}

interface ClaimRpcResult {
  status?: string
  claim_status?: string
  claim_key?: unknown
  execution_id?: string
  lawyer_id?: unknown
  payment_ids?: unknown
  total_amount?: unknown
  currency?: unknown
  payments?: unknown
  idempotency_key?: unknown
  provider_reference?: unknown
  error_code?: unknown
  reason?: unknown
  owned_by_caller?: unknown
  claims?: unknown
}

const DEFAULT_CURRENCY = 'CLP'

serve(async (req) => {
  // Server-to-server only: no browser CORS preflight support.
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204 })
  }

  // Only allow POST requests
  if (req.method !== 'POST') {
    return new Response('Method not allowed', {
      status: 405,
      headers: jsonHeaders,
    })
  }

  // Authenticate before creating a client or touching financial data.
  const auth = await authorizeCron(req)
  if (!auth.ok) {
    logOperational('auth', auth.code)
    return jsonResponse({ error: auth.publicError }, auth.status)
  }

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    )

    const workerId = crypto.randomUUID()
    const results: PayoutResult[] = []

    // Recover durable claims before selecting new pending payments. A lost
    // claim/begin response must be resumed by identity, not rediscovered by a
    // payments scan that excludes processing rows.
    const recovered = await recoverPayoutClaims(supabase, workerId)
    for (const claim of recovered) {
      results.push(await processRecoveredClaim(supabase, claim, workerId))
    }

    const cutoffDate = getPreviousMonday()
    const { data: payments, error } = await supabase
      .from('payments')
      .select('id, lawyer_id, lawyer_amount, currency, created_at')
      .eq('status', 'succeeded')
      .eq('payout_status', 'pending')
      .is('payout_claim_id', null)
      .eq('payout_eligible', true)
      .eq('confirmation_source', 'mercadopago_webhook')
      .not('confirmed_at', 'is', null)
      .not('payment_gateway_id', 'is', null)
      .neq('payment_gateway_id', '')
      .eq('currency', DEFAULT_CURRENCY)
      .lt('created_at', cutoffDate.toISOString())

    if (error) {
      throw new Error(`Failed to fetch pending payments: ${error.message}`)
    }

    if (!payments || payments.length === 0) {
      return jsonResponse({
        message: results.length ? 'Payout batch finished' : 'No pending payouts',
        processed: results,
      })
    }

    const grouped = groupPayments(payments)
    for (const payout of grouped) {
      results.push(await processPayout(supabase, payout, workerId))
    }

    return jsonResponse({
      message: 'Payout batch finished',
      processed: results,
    })
  } catch {
    logOperational('batch', 'UNEXPECTED_ERROR')
    return jsonResponse({ error: 'Internal server error' }, 500)
  }
})

type AuthResult =
  | { ok: true }
  | { ok: false; status: 401 | 500; code: string; publicError: string }

function isNonBlank(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

async function authorizeCron(req: Request): Promise<AuthResult> {
  let configuredSecret: string | undefined
  try {
    configuredSecret = Deno.env.get('PAYOUT_CRON_SECRET')
  } catch {
    return {
      ok: false,
      status: 500,
      code: 'AUTH_CONFIG_UNREADABLE',
      publicError: 'Configuration error',
    }
  }

  if (!isNonBlank(configuredSecret)) {
    return {
      ok: false,
      status: 500,
      code: 'AUTH_CONFIG_MISSING',
      publicError: 'Configuration error',
    }
  }

  const headerSecret = req.headers.get('x-cron-secret')
  if (!isNonBlank(headerSecret)) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_HEADER_MISSING',
      publicError: 'Unauthorized',
    }
  }

  let matches = false
  try {
    matches = await constantTimeEqual(configuredSecret, headerSecret)
  } catch {
    return {
      ok: false,
      status: 500,
      code: 'AUTH_COMPARE_FAILED',
      publicError: 'Internal server error',
    }
  }

  if (!matches) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_HEADER_INVALID',
      publicError: 'Unauthorized',
    }
  }

  return { ok: true }
}

async function constantTimeEqual(expected: string, received: string): Promise<boolean> {
  const encoder = new TextEncoder()
  const [expectedDigest, receivedDigest] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
    crypto.subtle.digest('SHA-256', encoder.encode(received)),
  ])
  const expectedBytes = new Uint8Array(expectedDigest)
  const receivedBytes = new Uint8Array(receivedDigest)

  if (expectedBytes.length !== receivedBytes.length) return false

  let difference = 0
  for (let index = 0; index < expectedBytes.length; index += 1) {
    difference |= expectedBytes[index] ^ receivedBytes[index]
  }
  return difference === 0
}

function logOperational(stage: string, code: string) {
  console.error(`[process-weekly-payouts] stage=${stage} code=${code}`)
}

function getPreviousMonday() {
  const date = new Date()
  const day = date.getDay()
  const diff = (day === 0 ? 6 : day - 1) // convert Sunday=0 to 6
  date.setDate(date.getDate() - diff)
  date.setHours(0, 0, 0, 0)
  return date
}

function groupPayments(payments: PaymentRecord[]): PayoutGroup[] {
  const map = new Map<string, PayoutGroup>()

  payments.forEach((payment) => {
    const canonicalLawyerId = payment.lawyer_id
    if (!canonicalLawyerId) return

    if (!map.has(canonicalLawyerId)) {
      map.set(canonicalLawyerId, {
        lawyerId: canonicalLawyerId,
        totalAmount: 0,
        currency: payment.currency ?? DEFAULT_CURRENCY,
        paymentIds: [],
        paymentAmounts: [],
      })
    }

    const group = map.get(canonicalLawyerId)!
    group.paymentIds.push(payment.id)
    group.paymentAmounts.push(payment.lawyer_amount)
    group.totalAmount += payment.lawyer_amount
    if (!group.currency && payment.currency) {
      group.currency = payment.currency
    }
  })

  return Array.from(map.values())
}

class PayoutFailure extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'PayoutFailure'
    this.code = code
  }
}

class ProviderRejectedError extends PayoutFailure {
  readonly providerReference: string | null

  constructor(providerReference: string | null = null) {
    super('PROVIDER_REJECTED', 'Provider rejected the transfer')
    this.name = 'ProviderRejectedError'
    this.providerReference = providerReference
  }
}

class ProviderAmbiguousError extends PayoutFailure {
  readonly providerReference: string | null

  constructor(providerReference: string | null) {
    super('PROVIDER_RESULT_AMBIGUOUS', 'Provider result is ambiguous; reconciliation required')
    this.name = 'ProviderAmbiguousError'
    this.providerReference = providerReference
  }
}

const MAX_PAYOUT_LOG_AMOUNT = 2147483647
const DEFAULT_REQUEST_TIMEOUT_MS = 15000
const PAYOUT_PENDING_STATUSES = new Set(['pending', 'in_process', 'processing', 'authorized'])
const PAYOUT_ACCEPTED_STATUSES = new Set(['approved', 'completed', 'succeeded', 'success'])
const PAYOUT_REJECTED_STATUSES = new Set(['rejected', 'failed', 'cancelled', 'canceled', 'error'])

async function processPayout(
  supabase: SupabaseClient,
  payout: PayoutGroup,
  workerId: string,
): Promise<PayoutResult> {
  const claimKey = buildPayoutClaimKey(payout)
  const executionId = crypto.randomUUID()
  const claim = await claimPayout(supabase, payout, executionId, claimKey)

  if (claim.status === 'not_claimed') {
    return { lawyerId: payout.lawyerId, status: 'skipped', reason: 'Already processing or claimed' }
  }

  if (claim.status !== 'claimed' && claim.status !== 'existing') {
    throw new PayoutFailure('CLAIM_FAILED', 'Payout claim failed; reconciliation may be required')
  }

  const returnedExecutionId = requireString(claim.execution_id)
  const returnedClaimKey = requireString(claim.claim_key) ?? claimKey
  if (!returnedExecutionId || returnedClaimKey !== claimKey) {
    throw new PayoutFailure('CLAIM_FAILED', 'Payout claim returned an inconsistent identity')
  }

  if (claim.status === 'existing' && claim.claim_status !== 'claimed') {
    return resultFromClaimState(payout.lawyerId, claim.claim_status, claim.error_code, claim.provider_reference)
  }

  let claimedPayout: PayoutGroup
  try {
    const claimed = parseClaimedPayments(claim)
    claimedPayout = payoutFromClaimedPayments(
      payout.lawyerId,
      optionalString(claim.currency) ?? DEFAULT_CURRENCY,
      claimed,
    )
    if (buildPayoutClaimKey(claimedPayout) !== claimKey) {
      throw new PayoutFailure('CLAIM_INCONSISTENT', 'Claimed payments do not match claim identity')
    }
    if (Number(claim.total_amount) !== claimedPayout.totalAmount) {
      throw new PayoutFailure('CLAIM_INCONSISTENT', 'Claimed total does not match claim amount')
    }
  } catch (error) {
    const failure = toPayoutFailure(error)
    logOperational('claim', failure.code)
    return finalizeFailure(supabase, payout, returnedExecutionId, claimKey, failure.code, null)
  }

  return processClaimedPayout(supabase, claimedPayout, returnedExecutionId, claimKey, workerId)
}

async function processClaimedPayout(
  supabase: SupabaseClient,
  payout: PayoutGroup,
  executionId: string,
  claimKey: string,
  workerId: string,
): Promise<PayoutResult> {
  try {
    const idempotencyKey = await createPayoutIdempotencyKey(claimKey)
    const begin = await beginPayoutTransfer(
      supabase,
      executionId,
      claimKey,
      payout.lawyerId,
      workerId,
      idempotencyKey,
    )

    if (!begin) {
      // The begin response may have been lost after commit. Do not mark the
      // claim failed; recovery will resume a claimed row or reconcile a stale
      // provider_pending row without sending a second transfer.
      logOperational('begin', 'BEGIN_UNCERTAIN')
      return { lawyerId: payout.lawyerId, status: 'reconciliation_required', reason: 'BEGIN_UNCERTAIN' }
    }

    if (begin.status === 'completed') {
      return { lawyerId: payout.lawyerId, status: 'completed', reference: optionalString(begin.provider_reference) ?? undefined }
    }
    if (begin.status === 'failed') {
      return { lawyerId: payout.lawyerId, status: 'failed', reason: optionalString(begin.error_code) ?? 'PAYOUT_FAILED' }
    }
    if (begin.status === 'reconciliation_required') {
      return resultFromClaimState(payout.lawyerId, begin.claim_status, begin.error_code, begin.provider_reference)
    }
    if (begin.status === 'not_authorized' || begin.status === 'not_found') {
      return { lawyerId: payout.lawyerId, status: 'reconciliation_required', reason: 'CLAIM_OWNERSHIP_MISMATCH' }
    }
    if (begin.status === 'locked' || (begin.status === 'already_pending' && begin.owned_by_caller !== true)) {
      // Another worker owns the provider attempt. Never call the provider and
      // never downgrade that worker's claim from here.
      return { lawyerId: payout.lawyerId, status: 'reconciliation_required', reason: 'PAYOUT_LOCKED_BY_OTHER_WORKER' }
    }
    if (begin.status !== 'provider_pending' && begin.status !== 'already_pending') {
      return { lawyerId: payout.lawyerId, status: 'reconciliation_required', reason: 'BEGIN_UNCERTAIN' }
    }

    let providerConfirmed = false
    let transferReference: string | null = null
    try {
      const { data: account, error: accountError } = await supabase
        .from('mercadopago_accounts')
        .select('mercadopago_user_id, access_token')
        .eq('user_id', payout.lawyerId)
        .single()
      if (accountError || !account?.access_token || !account?.mercadopago_user_id) {
        throw new PayoutFailure('ACCOUNT_MISSING', 'Missing linked Mercado Pago account; manual review required')
      }

      const transfer = await createTransfer(payout, account.mercadopago_user_id, idempotencyKey)
      providerConfirmed = true
      transferReference = String(transfer.id)

      try {
        const finalized = await finalizePayoutClaim(
          supabase,
          executionId,
          claimKey,
          payout.lawyerId,
          'completed',
          transferReference,
          null,
        )
        return resultFromFinalization(payout.lawyerId, finalized, transferReference)
      } catch {
        // The provider already confirmed. Never resend; retry only the local finalization.
        logOperational('finalize', 'PAYOUT_FINALIZE_FAILED')
        return finalizeReconciliation(
          supabase,
          payout,
          executionId,
          claimKey,
          'LOCAL_COMPLETION_FAILED',
          transferReference,
        )
      }
    } catch (error) {
      const failure = toPayoutFailure(error)
      logOperational('payout', failure.code)

      if (providerConfirmed) {
        // Never release or resend after external success, including a failed finalization.
        return finalizeReconciliation(
          supabase,
          payout,
          executionId,
          claimKey,
          failure.code,
          transferReference,
        )
      }

      if (failure instanceof ProviderAmbiguousError) {
        // The provider may have accepted the transfer. Never retry automatically.
        return finalizeReconciliation(
          supabase,
          payout,
          executionId,
          claimKey,
          'PROVIDER_RESULT_AMBIGUOUS',
          failure.providerReference,
        )
      }

      const providerReference = failure instanceof ProviderRejectedError ? failure.providerReference : null
      return finalizeFailure(supabase, payout, executionId, claimKey, failure.code, providerReference)
    }
  } catch (error) {
    const failure = toPayoutFailure(error)
    logOperational('payout', failure.code)
    return finalizeFailure(supabase, payout, executionId, claimKey, failure.code, null)
  }
}

async function claimPayout(
  supabase: SupabaseClient,
  payout: PayoutGroup,
  executionId: string,
  claimKey: string,
): Promise<ClaimRpcResult> {
  const { data, error } = await supabase.rpc('claim_payout_batch', {
    p_claim_key: claimKey,
    p_execution_id: executionId,
    p_lawyer_id: payout.lawyerId,
    p_payment_ids: payout.paymentIds,
    p_payment_amounts: payout.paymentAmounts,
    p_currency: payout.currency || DEFAULT_CURRENCY,
  })

  if (error) {
    throw new PayoutFailure('CLAIM_FAILED', 'Payout claim failed; reconciliation may be required')
  }
  if (!data || typeof data !== 'object') {
    throw new PayoutFailure('CLAIM_FAILED', 'Payout claim returned an invalid result')
  }
  return data as ClaimRpcResult
}

async function beginPayoutTransfer(
  supabase: SupabaseClient,
  executionId: string,
  claimKey: string,
  lawyerId: string,
  workerId: string,
  idempotencyKey: string,
): Promise<ClaimRpcResult | null> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const { data, error } = await supabase.rpc('begin_payout_transfer', {
        p_execution_id: executionId,
        p_claim_key: claimKey,
        p_lawyer_id: lawyerId,
        p_worker_id: workerId,
        p_idempotency_key: idempotencyKey,
      })

      if (!error && data && typeof data === 'object') {
        return data as ClaimRpcResult
      }
    } catch {
      // Retry once. If both responses are lost, the caller must not assume
      // failure: the transition may have committed.
    }
  }

  return null
}

async function recoverPayoutClaims(
  supabase: SupabaseClient,
  workerId: string,
): Promise<ClaimRpcResult[]> {
  const { data, error } = await supabase.rpc('recover_payout_claims', {
    p_worker_id: workerId,
  })

  if (error || !data || typeof data !== 'object') {
    throw new PayoutFailure('CLAIM_RECOVERY_FAILED', 'Payout claim recovery failed')
  }

  const claims = (data as ClaimRpcResult).claims
  if (!Array.isArray(claims)) {
    throw new PayoutFailure('CLAIM_RECOVERY_FAILED', 'Payout claim recovery returned an invalid result')
  }

  return claims.filter((claim): claim is ClaimRpcResult => !!claim && typeof claim === 'object')
}

function processRecoveredClaim(
  supabase: SupabaseClient,
  claim: ClaimRpcResult,
  workerId: string,
): Promise<PayoutResult> {
  const lawyerId = requireString(claim.lawyer_id)
  const executionId = requireString(claim.execution_id)
  const claimKey = requireString(claim.claim_key)

  if (!lawyerId || !executionId || !claimKey) {
    return Promise.resolve({
      lawyerId: lawyerId ?? 'unknown',
      status: 'reconciliation_required',
      reason: 'INVALID_RECOVERED_CLAIM',
    })
  }

  if (claim.status !== 'claimed') {
    return Promise.resolve(resultFromClaimState(lawyerId, claim.status, claim.error_code, claim.provider_reference))
  }

  let claimedPayout: PayoutGroup
  try {
    const claimed = parseClaimedPayments(claim)
    claimedPayout = payoutFromClaimedPayments(
      lawyerId,
      optionalString(claim.currency) ?? DEFAULT_CURRENCY,
      claimed,
    )
    if (!claimKey.startsWith('legacy:') && buildPayoutClaimKey(claimedPayout) !== claimKey) {
      throw new PayoutFailure('CLAIM_INCONSISTENT', 'Recovered claim does not match claim identity')
    }
    if (Number(claim.total_amount) !== claimedPayout.totalAmount) {
      throw new PayoutFailure('CLAIM_INCONSISTENT', 'Recovered total does not match claim amount')
    }
  } catch (error) {
    const failure = toPayoutFailure(error)
    logOperational('recover', failure.code)
    return finalizeFailure(
      supabase,
      { lawyerId, totalAmount: 0, currency: DEFAULT_CURRENCY, paymentIds: [], paymentAmounts: [] },
      executionId,
      claimKey,
      failure.code,
      null,
    )
  }

  return processClaimedPayout(supabase, claimedPayout, executionId, claimKey, workerId)
}

async function finalizePayoutClaim(
  supabase: SupabaseClient,
  executionId: string,
  claimKey: string,
  lawyerId: string,
  status: 'completed' | 'reconciliation_required' | 'failed',
  providerReference: string | null,
  errorCode: string | null,
): Promise<ClaimRpcResult> {
  const { data, error } = await supabase.rpc('finalize_payout_claim', {
    p_execution_id: executionId,
    p_claim_key: claimKey,
    p_lawyer_id: lawyerId,
    p_status: status,
    p_provider_reference: providerReference,
    p_error_code: errorCode,
  })

  if (error || !data || typeof data !== 'object') {
    throw new PayoutFailure('PAYOUT_FINALIZE_FAILED', 'Payout finalization failed')
  }
  return data as ClaimRpcResult
}

function payoutFromClaimedPayments(
  expectedLawyerId: string,
  expectedCurrency: string,
  claimed: ClaimPayment[],
): PayoutGroup {
  if (claimed.length === 0) {
    throw new PayoutFailure('CLAIM_FAILED', 'Payout claim did not return claimed payments')
  }

  const currency = (expectedCurrency || DEFAULT_CURRENCY).toUpperCase()
  const seen = new Set<string>()
  const paymentIds: string[] = []
  const paymentAmounts: number[] = []
  let totalAmount = 0

  for (const row of claimed) {
    if (row.lawyer_id !== expectedLawyerId) {
      throw new PayoutFailure('CLAIM_INCONSISTENT', 'Claimed payments have inconsistent lawyer')
    }
    if (row.currency !== currency) {
      throw new PayoutFailure('CLAIM_INCONSISTENT', 'Claimed payments have inconsistent currency')
    }
    if (!row.id || seen.has(row.id)) {
      throw new PayoutFailure('CLAIM_INCONSISTENT', 'Claimed payments contain a duplicate or missing id')
    }
    if (!Number.isSafeInteger(row.lawyer_amount) || row.lawyer_amount <= 0) {
      throw new PayoutFailure('CLAIM_INVALID_AMOUNT', 'Invalid claimed lawyer_amount; manual review required')
    }
    if (row.lawyer_amount > MAX_PAYOUT_LOG_AMOUNT) {
      throw new PayoutFailure('CLAIM_AMOUNT_RANGE', 'Claimed amount exceeds supported integer range')
    }

    totalAmount += row.lawyer_amount
    if (!Number.isSafeInteger(totalAmount) || totalAmount > MAX_PAYOUT_LOG_AMOUNT) {
      throw new PayoutFailure('CLAIM_AMOUNT_RANGE', 'Claimed amount exceeds supported integer range')
    }

    seen.add(row.id)
    paymentIds.push(row.id)
    paymentAmounts.push(row.lawyer_amount)
  }

  return {
    lawyerId: expectedLawyerId,
    totalAmount,
    currency,
    paymentIds,
    paymentAmounts,
  }
}

async function finalizeReconciliation(
  supabase: SupabaseClient,
  payout: PayoutGroup,
  executionId: string,
  claimKey: string,
  code: string,
  providerReference: string | null,
): Promise<PayoutResult> {
  try {
    const finalized = await finalizePayoutClaim(
      supabase,
      executionId,
      claimKey,
      payout.lawyerId,
      'reconciliation_required',
      providerReference,
      code,
    )
    return resultFromFinalization(payout.lawyerId, finalized, providerReference)
  } catch {
    logOperational('finalize', 'PAYOUT_FINALIZE_FAILED')
    return {
      lawyerId: payout.lawyerId,
      status: 'reconciliation_required',
      reason: code,
      reference: providerReference ?? undefined,
    }
  }
}

async function finalizeFailure(
  supabase: SupabaseClient,
  payout: PayoutGroup,
  executionId: string,
  claimKey: string,
  code: string,
  providerReference: string | null,
): Promise<PayoutResult> {
  try {
    const finalized = await finalizePayoutClaim(
      supabase,
      executionId,
      claimKey,
      payout.lawyerId,
      'failed',
      providerReference,
      code,
    )
    return resultFromFinalization(payout.lawyerId, finalized, providerReference)
  } catch {
    logOperational('finalize', 'PAYOUT_FINALIZE_FAILED')
    return {
      lawyerId: payout.lawyerId,
      status: 'reconciliation_required',
      reason: code,
      reference: providerReference ?? undefined,
    }
  }
}

function resultFromFinalization(
  lawyerId: string,
  finalized: ClaimRpcResult,
  fallbackReference: string | null,
): PayoutResult {
  const reference = optionalString(finalized.provider_reference) ?? fallbackReference ?? undefined
  if (finalized.status === 'completed') {
    return { lawyerId, status: 'completed', reference }
  }
  if (finalized.status === 'failed') {
    return {
      lawyerId,
      status: 'failed',
      reason: optionalString(finalized.error_code) ?? 'PAYOUT_FAILED',
      reference,
    }
  }
  return {
    lawyerId,
    status: 'reconciliation_required',
    reason: optionalString(finalized.error_code) ?? optionalString(finalized.reason) ?? 'PAYOUT_FINALIZE_UNCERTAIN',
    reference,
  }
}

function resultFromClaimState(
  lawyerId: string,
  claimStatus: unknown,
  errorCode: unknown,
  providerReference: unknown,
): PayoutResult {
  const reference = optionalString(providerReference) ?? undefined
  if (claimStatus === 'completed') {
    return { lawyerId, status: 'completed', reference }
  }
  if (claimStatus === 'failed') {
    return { lawyerId, status: 'failed', reason: optionalString(errorCode) ?? 'PAYOUT_FAILED', reference }
  }
  return {
    lawyerId,
    status: 'reconciliation_required',
    reason: optionalString(errorCode) ?? 'PROVIDER_RESULT_AMBIGUOUS',
    reference,
  }
}

function parseClaimedPayments(claim: ClaimRpcResult): ClaimPayment[] {
  if (!Array.isArray(claim.payments) || claim.payments.length === 0) {
    throw new PayoutFailure('CLAIM_FAILED', 'Payout claim did not return claimed payments')
  }

  return claim.payments.map((row) => {
    if (!row || typeof row !== 'object') {
      throw new PayoutFailure('CLAIM_FAILED', 'Payout claim returned an invalid payment')
    }
    const payment = row as Record<string, unknown>
    return {
      id: requireString(payment.id) ?? '',
      lawyer_id: requireString(payment.lawyer_id) ?? '',
      lawyer_amount: typeof payment.lawyer_amount === 'number' ? payment.lawyer_amount : Number.NaN,
      currency: typeof payment.currency === 'string' ? payment.currency : null,
    }
  })
}

function requireString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function toPayoutFailure(error: unknown): PayoutFailure {
  if (error instanceof PayoutFailure) return error
  return new PayoutFailure('UNEXPECTED_PAYOUT_ERROR', 'Payout processing failed')
}

function buildPayoutClaimKey(payout: PayoutGroup): string {
  if (!payout.lawyerId || !Array.isArray(payout.paymentIds) || !Array.isArray(payout.paymentAmounts)) {
    throw new PayoutFailure('CLAIM_FAILED', 'Invalid payout claim identity')
  }
  if (payout.paymentIds.length === 0 || payout.paymentIds.length !== payout.paymentAmounts.length) {
    throw new PayoutFailure('CLAIM_FAILED', 'Invalid payout claim identity')
  }

  const currency = (payout.currency || DEFAULT_CURRENCY).toUpperCase()
  const rows = payout.paymentIds.map((id, index) => {
    const amount = payout.paymentAmounts[index]
    if (!id || !Number.isSafeInteger(amount) || amount <= 0 || amount > MAX_PAYOUT_LOG_AMOUNT) {
      throw new PayoutFailure('CLAIM_INVALID_AMOUNT', 'Invalid payout claim amount')
    }
    return { id: id.toLowerCase(), amount }
  })

  rows.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))

  for (let index = 1; index < rows.length; index += 1) {
    if (rows[index - 1].id === rows[index].id) {
      throw new PayoutFailure('CLAIM_FAILED', 'Duplicate payment in payout claim')
    }
  }

  return [
    'v1',
    `lawyer=${payout.lawyerId.toLowerCase()}`,
    `currency=${currency}`,
    `payments=${rows.map(row => `${row.id}:${row.amount}`).join(',')}`,
  ].join('|')
}

async function createPayoutIdempotencyKey(claimKey: string): Promise<string> {
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(claimKey))
    return Array.from(new Uint8Array(digest))
      .map(byte => byte.toString(16).padStart(2, '0'))
      .join('')
  } catch {
    throw new PayoutFailure('IDEMPOTENCY_KEY_FAILED', 'Unable to build payout idempotency key')
  }
}

async function createTransfer(payout: PayoutGroup, providerUserId: string | number, idempotencyKey: string) {
  const platformToken = Deno.env.get('MERCADOPAGO_ACCESS_TOKEN')
  if (!platformToken) {
    throw new PayoutFailure('PROVIDER_CONFIG_MISSING', 'MERCADOPAGO_ACCESS_TOKEN is not configured')
  }

  // Destination is the provider account linked to the canonical lawyer identity.
  const payload = {
    amount: payout.totalAmount,
    currency_id: payout.currency || DEFAULT_CURRENCY,
    user_id: providerUserId,
    external_reference: `PAYOUT-${idempotencyKey}`,
    metadata: {
      payment_ids: payout.paymentIds,
    },
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), getRequestTimeoutMs())
  try {
    const response = await fetch('https://api.mercadopago.com/v1/transfer', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${platformToken}`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })

    if (!response.ok) {
      if (response.status >= 400 && response.status < 500 && ![408, 409, 429].includes(response.status)) {
        throw new ProviderRejectedError()
      }
      throw new ProviderAmbiguousError(null)
    }

    let transfer: { id?: unknown; status?: unknown }
    try {
      // Keep the AbortController active while the body is read. A response can
      // resolve headers and then stall while streaming the JSON body.
      transfer = await response.json()
    } catch {
      throw new ProviderAmbiguousError(null)
    }

    const providerReference = transfer?.id ? String(transfer.id) : null
    if (!providerReference) {
      throw new ProviderAmbiguousError(null)
    }

    const status = typeof transfer.status === 'string' ? transfer.status.toLowerCase() : ''
    if (PAYOUT_REJECTED_STATUSES.has(status)) {
      throw new ProviderRejectedError(providerReference)
    }
    if (PAYOUT_PENDING_STATUSES.has(status) || !PAYOUT_ACCEPTED_STATUSES.has(status)) {
      // A 2xx response without an accepted status is not proof of completion.
      throw new ProviderAmbiguousError(providerReference)
    }

    return { id: providerReference, status }
  } catch (error) {
    if (error instanceof PayoutFailure) throw error
    // A timeout or transport failure after the request may still have reached the provider.
    throw new ProviderAmbiguousError(null)
  } finally {
    clearTimeout(timeout)
  }
}

function getRequestTimeoutMs() {
  try {
    const configured = Number(Deno.env.get('PAYOUT_REQUEST_TIMEOUT_MS') ?? DEFAULT_REQUEST_TIMEOUT_MS)
    return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_REQUEST_TIMEOUT_MS
  } catch {
    return DEFAULT_REQUEST_TIMEOUT_MS
  }
}

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: jsonHeaders,
  })
}
