import {
  feltEquals,
  isValidFelt252,
  normalizeFelt,
  resolveSelector
} from "../starknet/felt.js";
import type { StarknetNetwork } from "../starknet/constants.js";
import type { PreflightVerdict } from "../starknet/preflight.js";

export interface SessionKeyPolicy {
  policyId?: string;
  network?: StarknetNetwork;
  accountAddress?: string;
  sessionPublicKey?: string;
  /** Unix timestamp in seconds when the Starknet AA session key expires. */
  expiresAt: number;
  /** Maximum spend per single transaction in atomic token units (integer string). */
  maxPerTxAtomic: string;
  /** Maximum cumulative spend in a rolling 24-hour window in atomic units. */
  maxDailyAtomic: string;
  /** Already spent in the current 24-hour window in atomic units (defaults to "0"). */
  spent24hAtomic?: string;
  /** Allowed target contract felt252 addresses. Empty or omitted fails closed unless allowAnyContract=true. */
  allowedContracts: string[];
  /** Allowed entrypoint names (e.g. "transfer", "swap") or felt252 selectors. */
  allowedSelectors: string[];
  /** Blocked entrypoint names or selectors (defaults to high-risk admin/upgrade selectors). */
  blockedSelectors?: string[];
  /** Optional explicit override to allow wildcard contracts (NOT recommended). */
  allowAnyContract?: boolean;
  /** Warn when post-tx 24h utilization meets or exceeds this percentage (default 80). */
  warnUtilizationPercent?: number;
}

export interface SessionCallIntent {
  targetContract: string;
  /** Entrypoint name (e.g. "transfer") or felt252 hex selector. */
  selector: string;
  /** Spend value in atomic units (integer string, default "0"). */
  valueAtomic?: string;
  /** Optional unix timestamp in seconds (defaults to current time). */
  nowUnix?: number;
}

export interface PolicyCheck {
  name: string;
  passed: boolean;
  severity: "INFO" | "WARN" | "FAIL";
  detail: string;
}

export interface SessionPolicyEvaluation {
  policyId: string;
  allowed: boolean;
  verdict: PreflightVerdict;
  resolvedTargetContract: string;
  resolvedSelectorHex: string;
  valueAtomic: string;
  remainingPerTxAtomic: string;
  remainingDailyAtomic: string;
  projected24hSpentAtomic: string;
  utilizationPercent: number;
  checks: PolicyCheck[];
  reasons: string[];
  summary: string;
}

export const DEFAULT_BLOCKED_SESSION_SELECTORS: readonly string[] = [
  "upgrade",
  "replace_class",
  "replace_class_hash",
  "set_implementation",
  "set_owner",
  "transfer_ownership",
  "change_owner",
  "revoke_all_sessions"
];

function parseNonNegativeBigInt(raw: string | undefined, label: string): bigint {
  const str = (raw ?? "0").trim();
  if (!/^\d+$/.test(str)) {
    throw new Error(`Invalid ${label}: expected non-negative integer string, got "${raw}"`);
  }
  return BigInt(str);
}

export function evaluateSessionKeyPolicy(
  policy: SessionKeyPolicy,
  intent: SessionCallIntent
): SessionPolicyEvaluation {
  const checks: PolicyCheck[] = [];
  const reasons: string[] = [];
  const nowUnix = intent.nowUnix ?? Math.floor(Date.now() / 1000);
  const policyId = policy.policyId ?? "starknet-session-policy";

  const maxPerTx = parseNonNegativeBigInt(policy.maxPerTxAtomic, "maxPerTxAtomic");
  const maxDaily = parseNonNegativeBigInt(policy.maxDailyAtomic, "maxDailyAtomic");
  const spent24h = parseNonNegativeBigInt(policy.spent24hAtomic ?? "0", "spent24hAtomic");
  const value = parseNonNegativeBigInt(intent.valueAtomic ?? "0", "valueAtomic");

  // 1. Validate target contract address
  let resolvedTarget = intent.targetContract.trim();
  if (!isValidFelt252(resolvedTarget)) {
    const msg = `Target contract "${intent.targetContract}" is not a valid Starknet felt252 address`;
    checks.push({ name: "target_felt_valid", passed: false, severity: "FAIL", detail: msg });
    reasons.push(msg);
  } else {
    resolvedTarget = normalizeFelt(resolvedTarget);
    checks.push({
      name: "target_felt_valid",
      passed: true,
      severity: "INFO",
      detail: `Target contract ${resolvedTarget} is a valid felt252`
    });
  }

  // 2. Resolve selector (supports both entrypoint name and felt252 hex)
  let resolvedSelectorHex = intent.selector.trim();
  let selectorValid = true;
  try {
    resolvedSelectorHex = resolveSelector(intent.selector);
    checks.push({
      name: "selector_valid",
      passed: true,
      severity: "INFO",
      detail: `Selector "${intent.selector}" resolved to ${resolvedSelectorHex}`
    });
  } catch (err) {
    selectorValid = false;
    const msg = err instanceof Error ? err.message : String(err);
    checks.push({ name: "selector_valid", passed: false, severity: "FAIL", detail: msg });
    reasons.push(msg);
  }

  // 3. Session expiry check
  if (nowUnix >= policy.expiresAt) {
    const msg = `Session key expired at unix ${policy.expiresAt} (current time ${nowUnix})`;
    checks.push({ name: "session_not_expired", passed: false, severity: "FAIL", detail: msg });
    reasons.push(msg);
  } else {
    const ttlSeconds = policy.expiresAt - nowUnix;
    const expiringSoon = ttlSeconds < 300;
    checks.push({
      name: "session_not_expired",
      passed: true,
      severity: expiringSoon ? "WARN" : "INFO",
      detail: expiringSoon
        ? `Session expires soon (${ttlSeconds}s remaining)`
        : `Session active (${ttlSeconds}s remaining)`
    });
  }

  // 4. Contract allowlist check (fail-closed by default)
  const validAllowlist = policy.allowedContracts.filter((c) => isValidFelt252(c));
  if (validAllowlist.length === 0 && !policy.allowAnyContract) {
    const msg = "Policy allowedContracts list is empty; failing closed";
    checks.push({ name: "contract_allowlist", passed: false, severity: "FAIL", detail: msg });
    reasons.push(msg);
  } else if (policy.allowAnyContract) {
    checks.push({
      name: "contract_allowlist",
      passed: true,
      severity: "WARN",
      detail: "Policy permits wildcard contracts (allowAnyContract=true); restrict to explicit targets in production"
    });
  } else if (isValidFelt252(resolvedTarget)) {
    const matched = validAllowlist.some((allowed) => feltEquals(allowed, resolvedTarget));
    if (!matched) {
      const msg = `Target contract ${resolvedTarget} is not in policy allowedContracts`;
      checks.push({ name: "contract_allowlist", passed: false, severity: "FAIL", detail: msg });
      reasons.push(msg);
    } else {
      checks.push({
        name: "contract_allowlist",
        passed: true,
        severity: "INFO",
        detail: `Target contract ${resolvedTarget} is explicitly allowlisted`
      });
    }
  }

  // 5. Blocked dangerous selectors check
  const blockedRaw = policy.blockedSelectors ?? [...DEFAULT_BLOCKED_SESSION_SELECTORS];
  const blockedResolved = new Set(blockedRaw.map((s) => resolveSelector(s)));
  if (selectorValid && blockedResolved.has(resolvedSelectorHex)) {
    const msg = `Selector "${intent.selector}" (${resolvedSelectorHex}) is explicitly blocked by session security policy`;
    checks.push({ name: "selector_not_blocked", passed: false, severity: "FAIL", detail: msg });
    reasons.push(msg);
  } else if (selectorValid) {
    checks.push({
      name: "selector_not_blocked",
      passed: true,
      severity: "INFO",
      detail: "Selector is not on the blocked admin/upgrade selector list"
    });
  }

  // 6. Selector allowlist check
  if (policy.allowedSelectors.length === 0) {
    const msg = "Policy allowedSelectors list is empty; failing closed";
    checks.push({ name: "selector_allowlist", passed: false, severity: "FAIL", detail: msg });
    reasons.push(msg);
  } else if (selectorValid) {
    const allowedResolved = new Set(policy.allowedSelectors.map((s) => resolveSelector(s)));
    if (!allowedResolved.has(resolvedSelectorHex)) {
      const msg = `Selector "${intent.selector}" (${resolvedSelectorHex}) is not in policy allowedSelectors`;
      checks.push({ name: "selector_allowlist", passed: false, severity: "FAIL", detail: msg });
      reasons.push(msg);
    } else {
      checks.push({
        name: "selector_allowlist",
        passed: true,
        severity: "INFO",
        detail: `Selector "${intent.selector}" is allowlisted`
      });
    }
  }

  // 7. Per-transaction spend cap
  if (value > maxPerTx) {
    const msg = `Requested spend ${value.toString()} exceeds per-tx cap ${maxPerTx.toString()}`;
    checks.push({ name: "per_tx_cap", passed: false, severity: "FAIL", detail: msg });
    reasons.push(msg);
  } else {
    checks.push({
      name: "per_tx_cap",
      passed: true,
      severity: "INFO",
      detail: `Requested spend ${value.toString()} is within per-tx cap ${maxPerTx.toString()}`
    });
  }

  // 8. 24-hour rolling spend cap
  const projected24h = spent24h + value;
  const remainingDailyBefore = maxDaily > spent24h ? maxDaily - spent24h : 0n;
  const remainingDailyAfter = maxDaily > projected24h ? maxDaily - projected24h : 0n;
  const remainingPerTx = maxPerTx > value ? maxPerTx - value : 0n;
  const utilizationPercent =
    maxDaily > 0n ? Number((projected24h * 10000n) / maxDaily) / 100 : projected24h > 0n ? 100 : 0;
  const warnPct = policy.warnUtilizationPercent ?? 80;

  if (projected24h > maxDaily) {
    const msg = `Projected 24h spend ${projected24h.toString()} exceeds 24h cap ${maxDaily.toString()} (remaining before tx: ${remainingDailyBefore.toString()})`;
    checks.push({ name: "daily_24h_cap", passed: false, severity: "FAIL", detail: msg });
    reasons.push(msg);
  } else if (utilizationPercent >= warnPct) {
    checks.push({
      name: "daily_24h_cap",
      passed: true,
      severity: "WARN",
      detail: `Projected 24h spend reaches ${utilizationPercent.toFixed(1)}% of daily cap (${projected24h.toString()} / ${maxDaily.toString()})`
    });
  } else {
    checks.push({
      name: "daily_24h_cap",
      passed: true,
      severity: "INFO",
      detail: `Projected 24h spend is ${utilizationPercent.toFixed(1)}% of daily cap`
    });
  }

  const allowed = !checks.some((c) => c.severity === "FAIL");
  const verdict: PreflightVerdict = !allowed
    ? "FAIL"
    : checks.some((c) => c.severity === "WARN")
      ? "WARN"
      : "PASS";

  const summary = allowed
    ? verdict === "WARN"
      ? `ALLOWED WITH WARNINGS for ${resolvedTarget}::${intent.selector}`
      : `ALLOWED for ${resolvedTarget}::${intent.selector}`
    : `DENIED (${reasons.length} violation${reasons.length === 1 ? "" : "s"}): ${reasons[0]}`;

  return {
    policyId,
    allowed,
    verdict,
    resolvedTargetContract: resolvedTarget,
    resolvedSelectorHex,
    valueAtomic: value.toString(),
    remainingPerTxAtomic: remainingPerTx.toString(),
    remainingDailyAtomic: remainingDailyAfter.toString(),
    projected24hSpentAtomic: projected24h.toString(),
    utilizationPercent,
    checks,
    reasons,
    summary
  };
}
