export type Severity = 'critical' | 'warning' | 'suggestion';

export type ReviewStatus = 'queued' | 'pending' | 'running' | 'completed' | 'failed';

export interface RepoRules {
  autoReview: boolean;
  postSummaryComment: boolean;
  postInlineComments: boolean;
  enabledSeverities: Severity[];
  ignorePaths: string[];
  maxFilesPerReview: number;
  customInstructions: string;
  fallbackRules?: string[];
}

export interface RepoStats {
  totalReviews: number;
  criticalCount?: number;
  warningCount?: number;
  suggestionCount?: number;
  lastReviewAt?: string | null;
}

export interface Repo {
  id: string;
  githubRepoId: number;
  ownerLogin: string;
  name: string;
  fullName: string;
  isPrivate: boolean;
  defaultBranch: string;
  htmlUrl: string;
  isConnected: boolean;
  reviewEnabled: boolean;
  webhookStatus: string;
  lastWebhookAt: string | null;
  rules: RepoRules;
  stats: RepoStats;
  isDemo: boolean;
}

export interface ReviewCounts {
  critical: number;
  warning: number;
  suggestion: number;
  total: number;
}

export interface Review {
  id: string;
  repositoryId: string;
  repoFullName?: string;
  prNumber: number;
  prTitle: string;
  prAuthorLogin: string;
  prUrl: string;
  baseRef: string;
  headRef: string;
  headSha: string;
  status: ReviewStatus | string;
  summary: string | null;
  changelog: string | null;
  riskScore: number;
  counts: ReviewCounts;
  filesReviewed: number;
  filesSkipped: number;
  additions: number;
  deletions: number;
  cacheHits: number;
  cacheMisses: number;
  durationMs: number;
  createdAt: string;
  isDemo: boolean;
  diff?: string;
}

export type FixStatus = 'none' | 'previewed' | 'applied' | 'failed';

export interface ReviewComment {
  id: string;
  filePath: string;
  line: number;
  severity: Severity;
  category: string;
  title: string;
  body: string;
  suggestion: string | null;
  fixStatus?: FixStatus;
  fixCommitSha?: string | null;
  fixedAt?: string | null;
}

export interface FixPreview {
  commentId: string;
  filePath: string;
  line: number;
  title: string;
  explanation: string;
  originalSnippet: string;
  fixedSnippet: string;
  headRef: string;
  headSha: string;
  fileSha: string;
}

export interface FixApplyResult {
  commentId: string;
  fixStatus: 'applied';
  fixCommitSha: string;
  commitUrl: string;
  fixedAt: string;
  reReviewQueued: boolean;
}

export type ReviewDetail = Review & { comments: ReviewComment[] };

export interface AnalyticsTrendPoint {
  date: string;
  critical: number;
  warning: number;
  suggestion: number;
}

export interface Analytics {
  totalReviews: number;
  criticalCount: number;
  warningCount: number;
  suggestionCount: number;
  cacheHitRate: number;
  tokensSaved: number;
  avgLatencyMs: number;
  trend: AnalyticsTrendPoint[];
}

export interface User {
  id: string;
  githubLogin: string;
  displayName: string | null;
  avatarUrl: string | null;
  role: string;
  isDemo: boolean;
}

export interface RepoPatch {
  isConnected?: boolean;
  reviewEnabled?: boolean;
  rules?: Partial<RepoRules>;
}

export type LlmProvider = 'gemini' | 'anthropic' | 'openai';

export interface LlmSettings {
  provider: LlmProvider | null;
  model: string | null;
  hasKey: boolean;
  keyMasked: string | null;
  keyUpdatedAt: string | null;
  usingOwnKey: boolean;
  serverFallbackAvailable: boolean;
  defaults: { provider: LlmProvider; model: string; fallbackModel: string };
}
