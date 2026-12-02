export type NodePhase = 'plan' | 'design' | 'build' | 'verify' | 'release';
export type ShowcaseSection = 'blueprint' | 'features' | 'progress';
export type IconTone = 'ocean' | 'teal' | 'violet' | 'emerald' | 'amber';
export type NodeStatus = 'locked' | 'active' | 'awaiting_approval' | 'passed' | 'rejected' | 'skipped';
export type EdgeKind = 'next' | 'reject';
export type ArtifactKind = 'text' | 'markdown' | 'mermaid' | 'json_checklist' | 'file_ref' | 'blob' | 'upstream_artifact';

export interface GateRule {
  type: 'minLength' | 'maxLength' | 'requiredHeadings' | 'containsMermaidDiagram' | 'minItems' | 'regex';
  value?: number;
  headings?: string[];
  diagramTypes?: string[];
  pattern?: string;
  flags?: string;
  message?: string;
}

export interface ContractSlot {
  key: string;
  label: string;
  kind: ArtifactKind;
  required: boolean;
  rules: GateRule[];
  fromNodeKey?: string;
  fromSlotKey?: string;
  description?: string;
}

export interface NodeGateConfig {
  mode: 'strict' | 'soft';
  humanApproval: 'required' | 'auto';
  approvalPrompt: string;
  allowRejectTo: string[];
  allowSkip: boolean;
}

export interface WorkflowNodeDef {
  nodeKey: string;
  title: string;
  phase: NodePhase;
  iconTone: IconTone;
  description: string;
  showcaseSection: ShowcaseSection;
  position: { x: number; y: number };
  inputs: ContractSlot[];
  outputs: ContractSlot[];
  gate: NodeGateConfig;
}

export interface WorkflowEdgeDef {
  id: string;
  from: string;
  to: string;
  type: EdgeKind;
  label: string;
}

export interface WorkflowGraph {
  nodes: WorkflowNodeDef[];
  edges: WorkflowEdgeDef[];
  viewport?: { x: number; y: number; zoom: number };
}

export interface WorkflowTemplate {
  id: string;
  slug: string;
  name: string;
  category: string;
  description: string;
  version: number;
  isBuiltin: boolean;
  archivedAt: string | null;
  revision: number;
  nodeCount: number;
  humanGateCount: number;
  graph: WorkflowGraph;
  createdAt: string;
  updatedAt: string;
}

export interface GateFailure {
  slotKey: string;
  rule: string;
  expected: string;
  actual: string;
}

export interface GateEvaluation {
  allInputsReady: boolean;
  allOutputsReady: boolean;
  allRulesPassed: boolean;
  missingInputs: Array<{ slotKey: string; label: string; kind: string; fromNodeKey?: string }>;
  missingOutputs: Array<{ slotKey: string; label: string; kind: string; rules?: GateRule[] }>;
  failedRules: GateFailure[];
  requiresHumanApproval: boolean;
  humanApproved: boolean;
  canAutoAdvance: boolean;
  nextActionHint: string;
}

export interface RunArtifact {
  id: string;
  nodeKey: string;
  direction: 'input' | 'output';
  slotKey: string;
  kind: ArtifactKind;
  version: number;
  contentText: string;
  contentPreview: string;
  truncated: boolean;
  fileRef: string;
  blobSha256: string;
  byteSize: number;
  submittedBy: 'user' | 'agent';
  validation: { valid: boolean; failures: GateFailure[] };
  createdAt: string;
}

export interface NodeDecision {
  id: string;
  nodeKey: string;
  decision: 'approve' | 'reject' | 'skip' | 'reopen';
  targetNodeKey: string | null;
  comment: string;
  createdAt: string;
}

export interface AuditEvent {
  id: string;
  nodeKey: string | null;
  actor: 'user' | 'agent' | 'system';
  action: string;
  status: string;
  detail: Record<string, unknown>;
  createdAt: string;
}

export interface RunNodeState {
  status: NodeStatus;
  rejectCount: number;
  enteredAt: string | null;
  passedAt: string | null;
  updatedAt: string;
}

export interface RunNodeDetail extends WorkflowNodeDef {
  state: RunNodeState;
  gateEvaluation: GateEvaluation;
  artifacts: RunArtifact[];
  decisions: NodeDecision[];
}

export interface WorkflowRunSummary {
  id: string;
  runCode: string;
  title: string;
  summary: string;
  templateId: string;
  templateName: string;
  templateVersion: number;
  status: 'active' | 'blocked' | 'completed' | 'archived';
  tags: string[];
  workspaceHint: string | null;
  revision: number;
  progress: { passed: number; total: number; percent: number };
  activeNodes: Array<{ nodeKey: string; title: string; status: NodeStatus }>;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowRunDetail extends WorkflowRunSummary {
  graph: WorkflowGraph;
  nodes: RunNodeDetail[];
  decisions: NodeDecision[];
  auditEvents: AuditEvent[];
}

export interface WorkflowSnapshot {
  conversationId: string | null;
  cwd: string;
  attachedRunId: string | null;
  attachedSectionPreview: string | null;
  templates: WorkflowTemplate[];
  runs: WorkflowRunSummary[];
  selectedRun: WorkflowRunDetail | null;
  versionStamp: string;
}

export type ActiveTab = 'canvas' | 'runner' | 'showcase';
