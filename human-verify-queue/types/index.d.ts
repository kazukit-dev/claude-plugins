export type Decision = {
  name: string;
  task: string;
  waiting: string;
  context: string;
};

declare module "claude-code" {
  interface PluginState {
    "human-verify-queue": {
      dir: string | null;
      decisions: Shaped<Decision[]>;
      answered: Shaped<string[]>;
      expanded: Shaped<string[]>;
    };
  }
}
