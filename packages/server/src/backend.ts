/** What the dashboard needs from WAOSS. The CLI implements it. */

export interface DashboardState {
  project: string;
  provider: string;
  model: string | null;
  providers: string[];
  testCommand: boolean;
  lite: boolean;
  github: string | null;
}

export interface RunRequest {
  mode: "chat" | "team" | "review";
  text: string;
}

export interface ApprovalDetails {
  tool: string;
  /** The permission being asked for, or "review" for keeping finished changes. */
  permission: string;
  summary: string;
}

export type RunEvent =
  | { type: "text"; text: string }
  | { type: "note"; text: string }
  | { type: "tool"; name: string; detail: string }
  | ({ type: "approval"; id: string } & ApprovalDetails)
  | { type: "approval_closed"; id: string; allowed: boolean }
  | { type: "done"; status: string; changed: string[] }
  | { type: "error"; message: string };

export interface RunHooks {
  signal: AbortSignal;
  emit(event: RunEvent): void;
  /** Asks the person at the browser. Resolves to false if they go away. */
  approve(details: ApprovalDetails, signal: AbortSignal): Promise<boolean>;
}

export interface ChangeSummary {
  id: string;
  label: string;
  startedAt: string;
  undone: boolean;
  files: string[];
}

export interface UndoSummary {
  restored: string[];
  conflicts: string[];
  failed: { path: string; reason: string }[];
}

export interface MemorySummary {
  notes: { id: number; text: string }[];
  tasks: { task: string; status: string; at: string }[];
}

export interface Backend {
  state(): Promise<DashboardState>;
  run(request: RunRequest, hooks: RunHooks): Promise<void>;
  setModel(provider: string, model: string | undefined): Promise<void>;
  /** Starts a new conversation. */
  reset(): Promise<void>;
  changes(): Promise<ChangeSummary[]>;
  diff(id: string): Promise<{ path: string; diff: string }[]>;
  undo(id: string | undefined, force: boolean): Promise<UndoSummary>;
  memory(): Promise<MemorySummary>;
  remember(text: string): Promise<void>;
  forget(id: number): Promise<void>;
  files(): Promise<string[]>;
  file(path: string): Promise<{ path: string; content: string; truncated: boolean }>;
}
