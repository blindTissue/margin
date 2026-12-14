export type NodeId = string;
export type BranchId = string;
export type ReasoningEffort = 'off' | 'low' | 'medium' | 'high';

export interface TextAnchor {
  quote: string;      // Exact highlighted text in rendered R_k
  prefix: string;     // ~40 chars immediately preceding quote in rendered text
  suffix: string;     // ~40 chars immediately following quote in rendered text
  textStart: number;  // Start char offset in rendered plain text of R_k
  textEnd: number;    // End char offset in rendered plain text of R_k
}

export interface TurnTelemetry {
  model: string;
  ttftMs: number | null;              // Request dispatch -> first non-empty streamed token
  totalMs: number;
  promptTokens: number | null;
  cachedTokens: number | null;
  completionTokens: number | null;
  reasoningTokens?: number | null;
  answerTokens?: number | null;
  tokPerSec?: number | null;          // Overall decode speed (tok/s)
  reasoningTokPerSec?: number | null; // Reasoning phase decode speed (tok/s)
  answerTokPerSec?: number | null;    // Non-reasoning (answer) phase decode speed (tok/s)
  cacheHitRate: number | null;        // cachedTokens / promptTokens (0..1)
  reasoningEffort: ReasoningEffort;
  isMock?: boolean;
}

export interface MergeMeta {
  sourceBranchId: BranchId;
  sourceLeafId: NodeId;
  sourceAnchorNodeId: NodeId;    // R_k where the side branch originated
  quote: string;
  condensed: boolean;            // true if LLM condense ran, false if skipped (<150 tokens)
  deltaTokens: number;
  condenseTelemetry?: TurnTelemetry;
}

export interface ImageAttachment {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly dataUrl: string;
  readonly width?: number;
  readonly height?: number;
}

export interface WebSearchSource {
  readonly title: string;
  readonly url: string;
  readonly snippet?: string;
}

export interface WebActivityEvent {
  readonly id: string;
  readonly type: 'web_search' | 'fetch_url' | 'error';
  readonly status: 'running' | 'done' | 'error';
  readonly query?: string;
  readonly provider?: string;
  readonly url?: string;
  readonly title?: string;
  readonly results?: readonly WebSearchSource[];
  readonly charCount?: number;
  readonly truncated?: boolean;
  readonly error?: string;
}

export interface TreeNode {
  readonly id: NodeId;
  readonly parentId: NodeId | null;
  readonly role: 'system' | 'user' | 'assistant';
  readonly kind: 'system' | 'message' | 'side_opening' | 'merge';
  readonly content: string;                      // Immutable once status !== 'streaming'
  readonly images?: readonly ImageAttachment[];  // Optional immutable user image attachments
  readonly reasoningContent?: string;            // Displayed in collapsible UI; NEVER sent in buildPrompt
  readonly webActivity?: readonly WebActivityEvent[]; // Displayed in collapsible UI; NEVER sent in buildPrompt
  readonly anchor?: TextAnchor;                  // Present on kind === 'side_opening'
  readonly mergeMeta?: MergeMeta;                // Present on kind === 'merge'
  readonly status: 'streaming' | 'final' | 'stopped' | 'error';
  readonly telemetry?: TurnTelemetry;            // Present on assistant nodes
  readonly createdAt: number;
}

export interface SideBranchMeta {
  id: BranchId;                        // Matches openingNodeId
  anchorNodeId: NodeId;                // R_k.id
  openingNodeId: NodeId;               // First user node (kind: 'side_opening')
  leafId: NodeId;                      // Current tip of this side branch
  status: 'open' | 'resolved' | 'merged' | 'promoted';
  mergedNodeId?: NodeId;
}

export interface ConversationTree {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  rootId: NodeId;                      // Immutable system prompt node
  mainLeafId: NodeId;
  nodes: Record<NodeId, TreeNode>;
  sideBranches: Record<BranchId, SideBranchMeta>;
  // Remembers the last active leaf for any demoted/sibling main continuation child of a fork node R_k
  lastLeafByChild: Record<NodeId, NodeId>;
}

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | ChatContentPart[];
}
