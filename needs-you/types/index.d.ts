export type Decision = {
  name: string;
  task: string;
  waiting: string;
  context: string;
};

export type Asked = {
  lastId: number;
  decisions: (Decision & { id: string; reply?: string })[];
};

export type Summary = { running: number; done: number };

export type BoardIssue = {
  number: number;
  text: string;
  isChecked: boolean;
  detail: string;
};

export type BoardActivity = { at: string; msg: string };

export type BoardPr = {
  number: number;
  state: string;
  ci: "pass" | "fail" | "running" | "-";
};

export type BoardPrs = {
  dir: string | null;
  fetchedAt: number | null;
  byName: Record<string, BoardPr>;
};

export type BoardAgent = {
  name: string;
  state: "needs" | "blocked" | "working" | "done";
  stage: string;
  waiting: string;
  pr?: BoardPr;
  issues: BoardIssue[];
  activity: BoardActivity[];
};

export type Board = {
  project: string;
  order: string[];
  agents: BoardAgent[];
  counts: { working: number; needs: number; done: number };
};

export type BoardCommit = { hash: string; subject: string };

export type BoardBranch = {
  name: string;
  branch: string;
  ahead: number;
  commits: BoardCommit[];
};

export type BoardFork = {
  at: number | null;
  base: BoardCommit;
  branches: BoardBranch[];
};

export type BoardTree = {
  dir: string | null;
  main: BoardCommit | null;
  trunk: string | null;
  forks: BoardFork[];
};

export type BoardProbe = { state: string; log: BoardActivity[] };

export type BoardProbes = {
  dir: string | null;
  byName: Record<string, BoardProbe>;
};

export type BoardProject = {
  dir: string;
  top: string | null;
  name: string;
  zone: number;
};

export type BoardSent = { dir: string | null; keys: string[] };

export type BoardIssueOpen = { dir: string | null; keys: string[] };

declare module "claude-code" {
  interface PluginState {
    "needs-you": {
      dir: string | null;
      decisions: Shaped<Decision[]>;
      answered: Shaped<string[]>;
      expanded: Shaped<string[]>;
      summary: Shaped<Summary>;
      pending: Shaped<string[]>;
      asked: Shaped<Asked>;
      board: Shaped<Board | null>;
      probes: Shaped<BoardProbes>;
      prs: Shaped<BoardPrs>;
      project: Shaped<BoardProject | null>;
      sent: Shaped<BoardSent>;
      tree: Shaped<BoardTree>;
      issueOpen: Shaped<BoardIssueOpen>;
    };
  }
  interface McpToolInputs {
    "mcp__needs-you__set_decisions": {
      decisions: { waiting: string; context: string }[];
    };
  }
}
