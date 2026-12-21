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
    };
  }
  interface McpToolInputs {
    "mcp__needs-you__set_decisions": {
      decisions: { waiting: string; context: string }[];
    };
  }
}
