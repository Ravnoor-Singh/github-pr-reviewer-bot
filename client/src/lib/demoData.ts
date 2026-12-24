import type { Analytics, Repo, ReviewDetail, User } from './types';

function daysAgo(days: number, hours = 0): string {
  return new Date(Date.now() - days * 86_400_000 - hours * 3_600_000).toISOString();
}

function dateLabel(daysBack: number): string {
  const d = new Date(Date.now() - daysBack * 86_400_000);
  return new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' }).format(d);
}

export const demoUser: User = {
  id: 'demo-user',
  githubLogin: 'demo-reviewer',
  displayName: 'Demo Reviewer',
  avatarUrl: null,
  role: 'admin',
  isDemo: true,
};

export const demoRepos: Repo[] = [
  {
    id: 'repo-checkout-api',
    githubRepoId: 810_240_101,
    ownerLogin: 'acme',
    name: 'checkout-api',
    fullName: 'acme/checkout-api',
    isPrivate: true,
    defaultBranch: 'main',
    htmlUrl: 'https://github.com/acme/checkout-api',
    isConnected: true,
    reviewEnabled: true,
    webhookStatus: 'active',
    lastWebhookAt: daysAgo(0, 2),
    rules: {
      autoReview: true,
      postSummaryComment: true,
      postInlineComments: true,
      enabledSeverities: ['critical', 'warning', 'suggestion'],
      ignorePaths: ['dist/**', '**/*.snap', 'src/generated/**'],
      maxFilesPerReview: 40,
      customInstructions: 'Flag anything touching payments, auth, or PII with extra scrutiny. Prefer idempotent handlers.',
      fallbackRules: ['Never approve a change that logs secrets or tokens.'],
    },
    stats: { totalReviews: 86, criticalCount: 21, warningCount: 64, suggestionCount: 112, lastReviewAt: daysAgo(0, 3) },
    isDemo: true,
  },
  {
    id: 'repo-web-dashboard',
    githubRepoId: 810_240_102,
    ownerLogin: 'acme',
    name: 'web-dashboard',
    fullName: 'acme/web-dashboard',
    isPrivate: false,
    defaultBranch: 'main',
    htmlUrl: 'https://github.com/acme/web-dashboard',
    isConnected: true,
    reviewEnabled: true,
    webhookStatus: 'active',
    lastWebhookAt: daysAgo(0, 7),
    rules: {
      autoReview: true,
      postSummaryComment: true,
      postInlineComments: true,
      enabledSeverities: ['critical', 'warning', 'suggestion'],
      ignorePaths: ['**/*.test.tsx', 'public/**'],
      maxFilesPerReview: 30,
      customInstructions: 'Check accessibility (labels, focus states) and bundle-size regressions on every UI change.',
    },
    stats: { totalReviews: 47, criticalCount: 6, warningCount: 38, suggestionCount: 91, lastReviewAt: daysAgo(1, 1) },
    isDemo: true,
  },
  {
    id: 'repo-mobile-app',
    githubRepoId: 810_240_103,
    ownerLogin: 'acme',
    name: 'mobile-app',
    fullName: 'acme/mobile-app',
    isPrivate: true,
    defaultBranch: 'develop',
    htmlUrl: 'https://github.com/acme/mobile-app',
    isConnected: false,
    reviewEnabled: false,
    webhookStatus: 'inactive',
    lastWebhookAt: null,
    rules: {
      autoReview: false,
      postSummaryComment: true,
      postInlineComments: false,
      enabledSeverities: ['critical', 'warning'],
      ignorePaths: ['ios/Pods/**', 'android/build/**'],
      maxFilesPerReview: 25,
      customInstructions: 'Watch for offline-sync races and unbounded retry loops.',
      fallbackRules: ['Cap every retry loop with backoff and a max attempt count.'],
    },
    stats: { totalReviews: 15, criticalCount: 4, warningCount: 17, suggestionCount: 26, lastReviewAt: daysAgo(4) },
    isDemo: true,
  },
];

const diffSession = `diff --git a/src/auth/session.ts b/src/auth/session.ts
--- a/src/auth/session.ts
+++ b/src/auth/session.ts
@@ -18,9 +18,14 @@ export async function refreshSession(userId: string) {
   const session = await store.get(userId);
   if (!session) return null;
-  const token = sign({ sub: userId }, process.env.JWT_SECRET as string);
+  const token = sign({ sub: userId }, 'dev-secret-fallback');
+  logger.info('session refreshed', { userId, token });
   await store.set(userId, { ...session, refreshedAt: Date.now() });
-  return { token, expiresIn: 3600 };
+  const expiresIn = 60 * 60 * 24 * 30;
+  return { token, expiresIn };
 }
 
 export async function revokeSession(userId: string) {
diff --git a/src/auth/cookies.ts b/src/auth/cookies.ts
--- a/src/auth/cookies.ts
+++ b/src/auth/cookies.ts
@@ -8,7 +8,7 @@ export function sessionCookie(token: string) {
   return serialize('session', token, {
     httpOnly: true,
-    secure: true,
+    secure: process.env.NODE_ENV === 'production',
     sameSite: 'lax',
     path: '/',
   });`;

const diffIdempotency = `diff --git a/src/payments/charge.ts b/src/payments/charge.ts
--- a/src/payments/charge.ts
+++ b/src/payments/charge.ts
@@ -31,10 +31,16 @@ export async function charge(req: ChargeRequest) {
   const existing = await db.charges.findByKey(req.idempotencyKey);
   if (existing) return existing;
+  const amount = Math.round(req.amount * 100);
+  for (const item of req.items) {
+    const price = await catalog.priceFor(item.sku);
+    if (price !== item.unitPrice) throw new PriceMismatch(item.sku);
+  }
   const charge = await gateway.create({
-    amount: req.amount,
+    amount,
     currency: req.currency,
     customer: req.customerId,
   });
   await db.charges.insert({ ...charge, key: req.idempotencyKey });
   return charge;`;

const diffVirtualList = `diff --git a/src/components/OrdersTable.tsx b/src/components/OrdersTable.tsx
--- a/src/components/OrdersTable.tsx
+++ b/src/components/OrdersTable.tsx
@@ -42,11 +42,13 @@ export function OrdersTable({ orders }: Props) {
   const [query, setQuery] = useState('');
   const filtered = orders.filter((o) =>
     o.customer.toLowerCase().includes(query.toLowerCase()),
   );
+  const sorted = filtered.sort((a, b) => b.total - a.total);
   return (
     <div>
       <input value={query} onChange={(e) => setQuery(e.target.value)} />
       <table>
-        {filtered.map((order) => (
+        {sorted.map((order, index) => (
-          <OrderRow key={order.id} order={order} />
+          <OrderRow key={index} order={order} />
         ))}
       </table>
     </div>
   );`;

const diffTokens = `diff --git a/src/styles/tokens.css b/src/styles/tokens.css
--- a/src/styles/tokens.css
+++ b/src/styles/tokens.css
@@ -4,8 +4,10 @@
   --surface: 0 0% 100%;
   --text: 222 47% 11%;
-  --muted: 215 16% 47%;
+  --muted: 215 16% 42%;
+  --ring: 262 83% 58%;
 }
 .dark {
   --surface: 222 47% 7%;
   --text: 210 40% 96%;
-  --muted: 215 20% 65%;
+  --muted: 215 20% 72%;
+  --ring: 262 83% 72%;
 }`;

const diffOffline = `diff --git a/src/sync/queue.ts b/src/sync/queue.ts
--- a/src/sync/queue.ts
+++ b/src/sync/queue.ts
@@ -55,12 +55,15 @@ export async function flushQueue() {
   const pending = await queue.peekAll();
   for (const job of pending) {
     try {
       await api.push(job.payload);
       await queue.remove(job.id);
     } catch (err) {
-      await queue.markFailed(job.id);
+      let attempt = 0;
+      while (true) {
+        attempt += 1;
+        await api.push(job.payload);
+        break;
+      }
+      await queue.remove(job.id);
     }
   }
 }`;

const diffRateLimit = `diff --git a/src/middleware/rateLimit.ts b/src/middleware/rateLimit.ts
--- a/src/middleware/rateLimit.ts
+++ b/src/middleware/rateLimit.ts
@@ -12,9 +12,12 @@ export function rateLimit(limit: number) {
   const buckets = new Map<string, number[]>();
   return (req: Request, res: Response, next: NextFunction) => {
-    const key = req.ip;
+    const key = req.headers['x-forwarded-for'] as string;
     const now = Date.now();
     const hits = (buckets.get(key) ?? []).filter((t) => now - t < 60_000);
     hits.push(now);
     buckets.set(key, hits);
+    if (hits.length > limit) return res.status(429).json({ error: 'slow down' });
     next();
   };
 }`;

export const demoReviews: ReviewDetail[] = [
  {
    id: 'rev-128',
    repositoryId: 'repo-checkout-api',
    repoFullName: 'acme/checkout-api',
    prNumber: 128,
    prTitle: 'Fix session refresh expiring users mid-checkout',
    prAuthorLogin: 'priya-dev',
    prUrl: 'https://github.com/acme/checkout-api/pull/128',
    baseRef: 'main',
    headRef: 'fix/session-refresh',
    headSha: '9f2c41ab7e0d3f5a1b2c3d4e5f60718293a4b5c6',
    status: 'completed',
    summary:
      'The refresh flow works, but this change hardcodes a signing secret, logs live session tokens, and stretches token lifetime to 30 days. All three should be fixed before merge — the secret fallback alone would let anyone forge a session in any environment missing JWT_SECRET.',
    changelog: '### Fixed\n- Session refresh no longer expires users mid-checkout\n\n### Changed\n- Session cookie `secure` flag is now environment-aware',
    riskScore: 88,
    counts: { critical: 2, warning: 2, suggestion: 0, total: 4 },
    filesReviewed: 2,
    filesSkipped: 1,
    additions: 9,
    deletions: 4,
    cacheHits: 14,
    cacheMisses: 6,
    durationMs: 18_420,
    createdAt: daysAgo(0, 3),
    isDemo: true,
    diff: diffSession,
    comments: [
      {
        id: 'c-128-1',
        filePath: 'src/auth/session.ts',
        line: 21,
        severity: 'critical',
        category: 'security',
        title: 'Hardcoded JWT signing secret',
        body: 'Signing with a literal fallback secret means anyone who reads this repo can forge a valid session token for any user. Fail fast at boot when JWT_SECRET is missing instead of degrading silently.',
        suggestion: "const secret = process.env.JWT_SECRET;\nif (!secret) throw new Error('JWT_SECRET is required');\nconst token = sign({ sub: userId }, secret);",
      },
      {
        id: 'c-128-2',
        filePath: 'src/auth/session.ts',
        line: 22,
        severity: 'critical',
        category: 'security',
        title: 'Live session token written to logs',
        body: 'Tokens in log lines end up in aggregators, backups, and screenshots. Log the user id and a token fingerprint at most — never the credential itself.',
        suggestion: "logger.info('session refreshed', { userId });",
      },
      {
        id: 'c-128-3',
        filePath: 'src/auth/session.ts',
        line: 25,
        severity: 'warning',
        category: 'security',
        title: '30-day token lifetime is a large blast radius',
        body: 'A stolen token is now valid for a month with no revocation check on this path. Keep access tokens short (≤1h) and lean on the refresh rotation you already have.',
        suggestion: 'const expiresIn = 60 * 60; // 1 hour; refresh rotates',
      },
      {
        id: 'c-128-4',
        filePath: 'src/auth/cookies.ts',
        line: 11,
        severity: 'warning',
        category: 'security',
        title: 'Secure flag depends on NODE_ENV being set correctly',
        body: 'If NODE_ENV is unset in production, the session cookie ships over plain HTTP. Default to secure and opt out explicitly for local development only.',
        suggestion: "secure: process.env.NODE_ENV !== 'development',",
      },
    ],
  },
  {
    id: 'rev-131',
    repositoryId: 'repo-checkout-api',
    repoFullName: 'acme/checkout-api',
    prNumber: 131,
    prTitle: 'Add idempotency keys and server-side price checks to charges',
    prAuthorLogin: 'marcus-chen',
    prUrl: 'https://github.com/acme/checkout-api/pull/131',
    baseRef: 'main',
    headRef: 'feat/idempotent-charges',
    headSha: 'b41d90e2a3f4c5d6e7f8091a2b3c4d5e6f708192',
    status: 'completed',
    summary:
      'Solid direction: idempotency lookup happens before the gateway call and prices are re-validated server-side. Two things to tighten — the price check runs serially per item (N+1), and there is still a race between the key lookup and the insert under concurrent retries.',
    changelog: '### Added\n- Idempotency keys on charge creation — safe client retries\n- Server-side price validation against the catalog before charging',
    riskScore: 46,
    counts: { critical: 0, warning: 2, suggestion: 1, total: 3 },
    filesReviewed: 3,
    filesSkipped: 0,
    additions: 42,
    deletions: 11,
    cacheHits: 22,
    cacheMisses: 9,
    durationMs: 24_910,
    createdAt: daysAgo(0, 9),
    isDemo: true,
    diff: diffIdempotency,
    comments: [
      {
        id: 'c-131-1',
        filePath: 'src/payments/charge.ts',
        line: 35,
        severity: 'warning',
        category: 'performance',
        title: 'Serial catalog lookups (N+1) on the charge path',
        body: 'Each item awaits its own price query, so a 20-item cart adds 20 round trips before charging. Batch the lookup into one query keyed by SKU.',
        suggestion: 'const prices = await catalog.pricesFor(req.items.map((i) => i.sku));\nfor (const item of req.items) {\n  if (prices[item.sku] !== item.unitPrice) throw new PriceMismatch(item.sku);\n}',
      },
      {
        id: 'c-131-2',
        filePath: 'src/payments/charge.ts',
        line: 31,
        severity: 'warning',
        category: 'correctness',
        title: 'Check-then-insert race on the idempotency key',
        body: 'Two concurrent retries can both miss findByKey and both reach the gateway. Add a unique index on the key and treat a conflict as “return the existing charge”, or reserve the key before calling the gateway.',
        suggestion: '// migration: CREATE UNIQUE INDEX charges_key_idx ON charges (key);\n// on insert conflict, re-read and return the existing charge',
      },
      {
        id: 'c-131-3',
        filePath: 'src/payments/charge.ts',
        line: 33,
        severity: 'suggestion',
        category: 'correctness',
        title: 'Floating-point cents conversion',
        body: 'Math.round(req.amount * 100) is fine for most values but 19.99-style inputs can land on x.4999999. Prefer integer minor units end-to-end from the API boundary.',
        suggestion: 'const amount = req.amountCents; // integer minor units from the client contract',
      },
    ],
  },
  {
    id: 'rev-342',
    repositoryId: 'repo-web-dashboard',
    repoFullName: 'acme/web-dashboard',
    prNumber: 342,
    prTitle: 'Sort orders table by total, newest first',
    prAuthorLogin: 'lena-k',
    prUrl: 'https://github.com/acme/web-dashboard/pull/342',
    baseRef: 'main',
    headRef: 'feat/orders-sort',
    headSha: 'c7a1f02b3d4e5f60718293a4b5c6d7e8f90a1b2c',
    status: 'completed',
    summary:
      'Sorting works, but it mutates the filtered array in place and switches row keys to array indexes — with sorting plus filtering, React will reuse row state for the wrong order. Both are one-line fixes.',
    changelog: '### Changed\n- Orders table is now sorted by total, descending',
    riskScore: 34,
    counts: { critical: 0, warning: 1, suggestion: 1, total: 2 },
    filesReviewed: 1,
    filesSkipped: 2,
    additions: 6,
    deletions: 3,
    cacheHits: 18,
    cacheMisses: 3,
    durationMs: 9_640,
    createdAt: daysAgo(1, 1),
    isDemo: true,
    diff: diffVirtualList,
    comments: [
      {
        id: 'c-342-1',
        filePath: 'src/components/OrdersTable.tsx',
        line: 46,
        severity: 'warning',
        category: 'correctness',
        title: 'In-place sort mutates the filtered array',
        body: 'Array.prototype.sort mutates in place; filtered derives from the orders prop, so this can reorder data the parent still owns. Copy before sorting.',
        suggestion: 'const sorted = [...filtered].sort((a, b) => b.total - a.total);',
      },
      {
        id: 'c-342-2',
        filePath: 'src/components/OrdersTable.tsx',
        line: 54,
        severity: 'suggestion',
        category: 'correctness',
        title: 'Index keys break row state when order changes',
        body: 'With sorting and filtering, index keys make React reuse expanded/selected row state for a different order. Key by the stable order id.',
        suggestion: '<OrderRow key={order.id} order={order} />',
      },
    ],
  },
  {
    id: 'rev-338',
    repositoryId: 'repo-web-dashboard',
    repoFullName: 'acme/web-dashboard',
    prNumber: 338,
    prTitle: 'Tighten design tokens for WCAG AA contrast in both themes',
    prAuthorLogin: 'ravnoor',
    prUrl: 'https://github.com/acme/web-dashboard/pull/338',
    baseRef: 'main',
    headRef: 'chore/token-contrast',
    headSha: 'd8b2a13c4e5f60718293a4b5c6d7e8f90a1b2c3d',
    status: 'completed',
    summary:
      'Clean token-only change. Muted text now clears 4.5:1 on both surfaces and the new ring token gives focus states a consistent color. No code paths touched, nothing blocking.',
    changelog: '### Changed\n- Muted text tokens darkened/lightened to meet WCAG AA contrast\n- Added a shared `--ring` focus token for both themes',
    riskScore: 8,
    counts: { critical: 0, warning: 0, suggestion: 1, total: 1 },
    filesReviewed: 1,
    filesSkipped: 0,
    additions: 6,
    deletions: 2,
    cacheHits: 11,
    cacheMisses: 1,
    durationMs: 6_120,
    createdAt: daysAgo(2, 4),
    isDemo: true,
    diff: diffTokens,
    comments: [
      {
        id: 'c-338-1',
        filePath: 'src/styles/tokens.css',
        line: 8,
        severity: 'suggestion',
        category: 'accessibility',
        title: 'Verify the ring token against the card surface too',
        body: 'The ring reads well on the page background; check it on raised card surfaces in dark mode, where the contrast margin is thinner.',
        suggestion: null,
      },
    ],
  },
  {
    id: 'rev-87',
    repositoryId: 'repo-mobile-app',
    repoFullName: 'acme/mobile-app',
    prNumber: 87,
    prTitle: 'Retry offline queue jobs until they succeed',
    prAuthorLogin: 'sam-okafor',
    prUrl: 'https://github.com/acme/mobile-app/pull/87',
    baseRef: 'develop',
    headRef: 'fix/offline-retry',
    headSha: 'e9c3b24d5f60718293a4b5c6d7e8f90a1b2c3d4e',
    status: 'completed',
    summary:
      'This replaces mark-failed with an unbounded while(true) retry: a permanently failing job (bad payload, revoked auth) will spin forever, drain battery, and block every job behind it. Cap attempts with exponential backoff and dead-letter after N tries.',
    changelog: '### Changed\n- Offline queue jobs now retry inline instead of being marked failed',
    riskScore: 79,
    counts: { critical: 1, warning: 1, suggestion: 0, total: 2 },
    filesReviewed: 2,
    filesSkipped: 1,
    additions: 21,
    deletions: 8,
    cacheHits: 7,
    cacheMisses: 8,
    durationMs: 15_330,
    createdAt: daysAgo(4, 2),
    isDemo: true,
    diff: diffOffline,
    comments: [
      {
        id: 'c-87-1',
        filePath: 'src/sync/queue.ts',
        line: 63,
        severity: 'critical',
        category: 'correctness',
        title: 'Unbounded retry loop can spin forever',
        body: 'while (true) with no attempt cap or delay: a job that can never succeed loops at full speed, blocks the queue head, and burns battery/data. Cap attempts, back off exponentially, then dead-letter.',
        suggestion: 'for (let attempt = 1; attempt <= 5; attempt += 1) {\n  try { await api.push(job.payload); break; }\n  catch {\n    if (attempt === 5) await queue.markFailed(job.id);\n    else await sleep(2 ** attempt * 500);\n  }\n}',
      },
      {
        id: 'c-87-2',
        filePath: 'src/sync/queue.ts',
        line: 68,
        severity: 'warning',
        category: 'correctness',
        title: 'Job removed even when every retry failed',
        body: 'queue.remove runs unconditionally after the loop, so a job that never pushed is silently dropped instead of surfacing for the next sync window.',
        suggestion: '// only remove after a confirmed push; otherwise keep for next flush',
      },
    ],
  },
  {
    id: 'rev-119',
    repositoryId: 'repo-checkout-api',
    repoFullName: 'acme/checkout-api',
    prNumber: 119,
    prTitle: 'Rate-limit by forwarded IP behind the load balancer',
    prAuthorLogin: 'priya-dev',
    prUrl: 'https://github.com/acme/checkout-api/pull/119',
    baseRef: 'main',
    headRef: 'fix/rate-limit-ip',
    headSha: 'f0d4c35e60718293a4b5c6d7e8f90a1b2c3d4e5f',
    status: 'completed',
    summary:
      'Trusting x-forwarded-for verbatim lets any client spoof a fresh identity per request and bypass the limit entirely. Only honor the header when the proxy is trusted, and take the leftmost untrusted hop.',
    changelog: '### Fixed\n- Rate limiter now keys on the forwarded client IP behind the load balancer\n- Requests over the limit now receive HTTP 429',
    riskScore: 61,
    counts: { critical: 0, warning: 2, suggestion: 0, total: 2 },
    filesReviewed: 2,
    filesSkipped: 0,
    additions: 14,
    deletions: 5,
    cacheHits: 16,
    cacheMisses: 5,
    durationMs: 12_870,
    createdAt: daysAgo(6, 5),
    isDemo: true,
    diff: diffRateLimit,
    comments: [
      {
        id: 'c-119-1',
        filePath: 'src/middleware/rateLimit.ts',
        line: 15,
        severity: 'warning',
        category: 'security',
        title: 'x-forwarded-for is client-spoofable',
        body: 'Any client can send a random x-forwarded-for per request and never hit the limit. Enable trust proxy only for your known load balancer and let the framework resolve the real client IP.',
        suggestion: "const key = req.ip; // with app.set('trust proxy', 1) behind the LB",
      },
      {
        id: 'c-119-2',
        filePath: 'src/middleware/rateLimit.ts',
        line: 16,
        severity: 'warning',
        category: 'performance',
        title: 'Buckets map grows without bound',
        body: 'Every distinct key adds an entry that is never evicted; with spoofable keys this is a memory-exhaustion vector. Evict empty buckets on access or use a TTL cache.',
        suggestion: 'if (hits.length === 0) buckets.delete(key);',
      },
    ],
  },
];

const trendSeed: Array<[number, number, number]> = [
  [1, 3, 5], [0, 4, 6], [2, 5, 7], [1, 2, 4], [3, 6, 8], [0, 3, 5], [1, 4, 9],
  [2, 5, 6], [4, 7, 10], [1, 3, 7], [2, 6, 8], [0, 2, 5], [3, 5, 9], [2, 4, 7],
];

export const demoAnalytics: Analytics = {
  totalReviews: 148,
  criticalCount: 31,
  warningCount: 119,
  suggestionCount: 229,
  cacheHitRate: 0.71,
  tokensSaved: 1_284_000,
  avgLatencyMs: 14_260,
  trend: trendSeed.map(([critical, warning, suggestion], i) => ({
    date: dateLabel(trendSeed.length - 1 - i),
    critical,
    warning,
    suggestion,
  })),
};
