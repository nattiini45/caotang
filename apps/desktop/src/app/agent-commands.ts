/**
 * The agent controller's slash commands (agent-harness §2, "Slash commands"): a line from the Intent box resolved before any model
 * call into a request, a plan, a note under the box, or a restore the panel confirms; the project's own commands (skills, macros and
 * connected-server prompts); and the `/context` preview.
 */
import { t } from '@lingui/core/macro';
import { checkMacro, docResolverFor, expandMacro, macroCommandName, macroIntent, parseSlash, resolveSlash, withheldAnywhere, type AgentAttachment, type ContextOverrides, type PlanStep, type RequestContextPreview, type TurnReport } from '@caotang/harness';
import { createMcpTransport } from '@caotang/mcp-client';
import { messageOf } from '@caotang/ids';
import { captureTextAnchor } from '@caotang/storyboard';

import { AgentTurns } from './agent-turns.js';
import type { SubmitOptions } from './agent-types.js';
import { contextChoices, copyContext } from './context-choices.js';
import { currentEditorCaret } from './editor-selection.js';
import { formatCount } from '../i18n/locale.js';
import { commandArguments, expandSkillCommand, projectCommands, type ProjectCommand } from './project-commands.js';
import { contextNote, helpNote, restoreTarget, type CommandNote, type LineOutcome } from './slash-model.js';

type McpCommand = Extract<ProjectCommand, { kind: 'mcp' }>;

const KEPT: LineOutcome = { kind: 'kept' };
const SENT: LineOutcome = { kind: 'sent' };
const SHOWN: LineOutcome = { kind: 'shown' };

/** A plan the app built makes no planner call, so it cannot carry the writer's attachments: the chips stay for the next request. */
function sentKeeping(attachments: readonly AgentAttachment[]): LineOutcome {
  return attachments.length === 0 ? SENT : { kind: 'sent', attachmentsConsumed: false };
}

/* lingui-set comment="Interpolated values: calls, count, error, focus, mode, readError, reason, waiting" */

function promptNotRun(): string {
  return t`The prompt was not run. Review the server in Settings › MCP, then try again.`;
}

function staysInForeground(): string {
  return t`This command stays in the foreground so its skill restrictions or outside-text warnings are kept.`;
}

export abstract class AgentCommands extends AgentTurns {
  /** Shows `note` under the Intent box (or clears it), and answers `outcome`. */
  private noted<T>(note: CommandNote | null, outcome: T): T {
    this.commandNote = note;
    this.bump();
    return outcome;
  }

  /** The documents the project's rules keep from the agent. The rules are the session's, so this needs no harness download. */
  private withheldNow(): ReadonlySet<string> {
    return withheldAnywhere({ rules: this.session.rulesNow() }, this.session.state);
  }

  /**
   * Runs a line the Intent box sent (agent-harness §2, "Slash commands"). A line that is not a command is a request, queued while a turn
   * runs. A command is resolved here, before any model call: it becomes the plan it names (a turn of its own, whose card is decided like
   * any other), a request the panel forced to a card (`/plan`), an answer shown under the box (help, a missing or ambiguous argument,
   * the context), or the restore the panel confirms. While a turn runs, the commands that would start a turn or restore one wait for it
   * to end, and the text is kept; help and the context are answered at once.
   */
  sendLine(text: string, supplied: Readonly<Record<string, string>> = {}, promptSelection?: string, contextOverrides?: ContextOverrides, attachments: readonly AgentAttachment[] = []): LineOutcome {
    const choices = copyContext(contextOverrides);
    const line = text.trim();
    if (line === '') return SHOWN;
    const commandGeneration = ++this.commandGeneration;
    this.commandNote = null;
    const parsed = parseSlash(line);
    const projectCommand = parsed === undefined ? undefined : this.commands().find((command) => command.name === parsed.name);
    if ((projectCommand === undefined && parsed?.name.startsWith('mcp-') === true) ||
      ((promptSelection !== undefined || Object.keys(supplied).length > 0) &&
        (projectCommand?.kind !== 'mcp' || promptSelection === undefined || promptSelection !== this.promptSelection(projectCommand)))) {
      return this.noted({ kind: 'info', title: promptNotRun(), lines: [] }, KEPT);
    }
    if (projectCommand !== undefined) return this.sendProjectCommand(projectCommand, line, supplied, choices, attachments);
    const resolved = resolveSlash(line, this.slashContext());
    const starts = resolved.kind === 'plan' || (resolved.kind === 'intent' && resolved.command !== undefined) || (resolved.kind === 'session' && resolved.action === 'restore');
    if (this.busy && starts) {
      return this.noted({ kind: 'info', title: t`A turn is running`, lines: [t`Commands that start or restore a turn run between turns. Wait for this one to end or stop it, then send the line again.`] }, KEPT);
    }
    switch (resolved.kind) {
      case 'intent': {
        if (resolved.note !== undefined) this.commandNote = { kind: 'info', title: 'Sent as a request', lines: [resolved.note] };
        const options: SubmitOptions = { contextOverrides: choices, ...(attachments.length === 0 ? {} : { attachments }), ...(resolved.command === undefined ? {} : { command: resolved.command }), ...(resolved.forcePlan === true ? { forcePlan: true } : {}) };
        if (this.busy) this.enqueue(resolved.intent, options);
        else void this.submit(resolved.intent, options);
        this.bump();
        return SENT;
      }
      case 'plan':
        void this.submitPlan(resolved.intent, resolved.plan, { command: resolved.command, contextOverrides: choices });
        return sentKeeping(attachments);
      case 'ask':
        return this.noted({ kind: 'ask', title: resolved.message, lines: resolved.candidates ?? [] }, KEPT);
      case 'session': {
        if (resolved.action === 'help') {
          const help = helpNote(resolved.arg);
          return this.noted({ ...help, lines: [...help.lines, ...this.commands().map((command) => `/${command.name} ${command.args.map((arg) => arg.hint).join(' ')} — ${command.description}`)] }, SHOWN);
        }
        if (resolved.action === 'context') {
          // The preview is the chat session's, which needs the harness's download; the note appears under the box once it has loaded.
          void this.showContext(choices, commandGeneration, attachments);
          return SHOWN;
        }
        const target = restoreTarget(
          this.turns.map((turn) => ({
            turnId: turn.turnId,
            report: turn.report,
            checkpoint: turn.checkpoint !== null,
            stands: turn.checkpoint !== null && this.session.undo.group(turn.checkpoint.undoGroupId) !== undefined,
          })),
          resolved.arg,
        );
        if ('says' in target) return this.noted({ kind: 'info', title: target.says, lines: [] }, KEPT);
        this.bump();
        return { kind: 'restore', turnId: target.turn.turnId, summary: target.turn.report?.summary ?? '' };
      }
    }
  }

  commands(): readonly ProjectCommand[] {
    const client = this.session.commandClient();
    const prompts = client?.settings().servers.flatMap((server) => server.enabled && client.healthOf(server.key)?.state !== 'configured' ? client.listPrompts(server.key) : []) ?? [];
    return projectCommands(this.session.skills().rows, this.session.macros(), prompts);
  }

  private sendProjectCommand(command: ProjectCommand, line: string, supplied: Readonly<Record<string, string>>, contextOverrides?: ContextOverrides, attachments: readonly AgentAttachment[] = []): LineOutcome {
    const keep = (title: string, missing?: string, values?: Readonly<Record<string, string>>): LineOutcome =>
      this.noted({ kind: 'ask', title, lines: [], ...(missing === undefined ? {} : { argument: { name: missing, line, ...(values === undefined ? {} : { values, ...(command.kind === 'mcp' ? { promptSelection: this.promptSelection(command) } : {}) }) } }) }, KEPT);
    if (this.busy) return keep(t`A turn is running. Wait for it to end or stop it, then send the command again.`);
    if (command.kind === 'skill') {
      const row = command.row;
      if (row.review !== 'reviewed') return keep(t`Read and approve this skill in Skills, then send the command again.`);
      const node = this.activeNode();
      const caret = currentEditorCaret();
      const document = caret === null || caret.dirty ? undefined : this.session.state.documents.get(caret.docId);
      const selection = document === undefined || caret === null || caret.from === caret.to ? null : captureTextAnchor(document.body, caret.from, caret.to, document.revision);
      const withheld = this.withheldNow();
      const expanded = expandSkillCommand(command, line, {
        ...(node === undefined || !this.session.state.documents.has(node.id) || withheld.has(node.id) ? {} : { DOC: node.title }),
        ...(selection === null || selection === undefined || caret === null || withheld.has(caret.docId) ? {} : { SELECTION: JSON.stringify({ doc: caret.docId, ...selection }) }),
      });
      if (!expanded.ok) {
        const name = expanded.error.missing.slice(1);
        if (name === 'SELECTION' || name === 'DOC') return keep(t`Focus a document and select saved text in the editor, then send the command again.`);
        return keep(t`Add the missing argument to run this command.`, name);
      }
      void this.submit(expanded.value, { command: command.name, contextOverrides, writerSkill: { name: row.name, pin: row.skill.pin, body: expanded.value }, hiddenFromPlanner: true, ...(attachments.length === 0 ? {} : { attachments }) });
      return this.noted({ kind: 'info', title: staysInForeground(), lines: [] }, SENT);
    }
    const args = commandArguments(line, command.args, supplied);
    if (args.missing !== undefined) return keep(t`Add the missing argument to run this command.`, args.missing, command.kind === 'mcp' ? args.values : undefined);
    if (command.kind === 'macro') {
      const values = Object.fromEntries(Object.entries(args.values).flatMap(([name, value]) => {
        const spec = command.macro.params.properties[name];
        if ((spec?.kind === 'integer' || spec?.kind === 'number') && !command.macro.params.required.includes(name) && value.trim() === '') return [];
        return [[name, spec?.kind === 'integer' || spec?.kind === 'number' ? Number(value) : spec?.kind === 'boolean' ? (value === 'true' ? true : value === 'false' ? false : value) : value]];
      }));
      const result = this.runMacro(command.macro.id, values, contextOverrides);
      return result.started ? sentKeeping(attachments) : keep(result.problem);
    }
    void this.runPrompt(command, args.values, contextOverrides, attachments);
    return SENT;
  }

  private promptSelection(command: McpCommand): string {
    return JSON.stringify({ prompt: command.prompt, server: this.session.commandClient()?.serverFor(command.prompt.serverKey) });
  }

  private async runPrompt(command: McpCommand, args: Record<string, string>, contextOverrides?: ContextOverrides, attachments: readonly AgentAttachment[] = []): Promise<void> {
    const client = this.session.commandClient();
    if (client === undefined) return;
    const abort = this.begin(t`Run the selected connected-server prompt.`, command.name);
    this.noted({ kind: 'info', title: t`Reading the connected-server prompt…`, lines: [] }, undefined);
    let text: string | undefined;
    try {
      const result = await createMcpTransport(client).readPrompt(command.prompt.serverKey, command.prompt.name, args, { signal: abort.signal });
      if (abort.signal.aborted || this.detached) return;
      text = result.messages.map((message) => `${message.role}:\n${(message.content as { readonly type: 'text'; readonly text: string }).text}`).join('\n\n');
    } catch (error) {
      this.commandNote = { kind: 'info', title: promptNotRun(), lines: [messageOf(error)] };
    } finally {
      this.move({ type: 'finish', owner: abort, keepEarly: true });
      if (text === undefined) this.afterTurn(null);
      this.bump();
    }
    if (text === undefined) return;
    this.noted({
      kind: 'prompt',
      title: t`Messages from ${{ serverName: command.prompt.serverName }}, not written by you`,
      lines: [],
      prompt: {
        command: command.name,
        serverName: command.prompt.serverName,
        name: command.prompt.name,
        text,
        ...(contextOverrides === undefined ? {} : { contextOverrides }),
        ...(attachments.length === 0 ? {} : { attachments }),
      },
    }, undefined);
  }

  /** Sends the connected-server prompt whose messages the writer just read in full. Opening the preview never sends anything. */
  confirmPrompt(): void {
    const note = this.commandNote;
    if (note?.kind !== 'prompt' || note.prompt === undefined || this.busy) return;
    const prompt = note.prompt;
    this.noted({ kind: 'info', title: staysInForeground(), lines: [] }, undefined);
    void this.submit(t`Run the selected connected-server prompt.`, {
      command: prompt.command, hiddenFromPlanner: true,
      ...(prompt.contextOverrides === undefined ? {} : { contextOverrides: prompt.contextOverrides }),
      ...(prompt.attachments === undefined ? {} : { attachments: prompt.attachments }),
      outsidePrompt: { serverName: prompt.serverName, name: prompt.name, text: prompt.text },
    });
  }

  /** `/context`: what the next chat turn would send, as a note under the Intent box (agent-harness §2). */
  private async showContext(contextOverrides: ContextOverrides | undefined, generation: number, attachments: readonly AgentAttachment[] = []): Promise<void> {
    const running = this.busy;
    if (!running) this.noted({ kind: 'context', title: t`Loading the context preview…`, lines: [] }, undefined);
    let request: RequestContextPreview | null | undefined;
    try {
      request = running ? this.turns.find((turn) => turn.turnId === this.runningTurnId)?.requestContext : await this.previewRequest('', { contextOverrides, ...(attachments.length === 0 ? {} : { attachments }) });
    } catch {
      if (generation !== this.commandGeneration) return;
      return this.noted({ kind: 'info', title: t`The context preview could not load.`, lines: [t`Run /context again to retry. No request was sent.`] }, undefined);
    }
    if (generation !== this.commandGeneration) return;
    if (!running && this.busy) return this.showContext(contextOverrides, generation, attachments);
    if (request === null || request === undefined) {
      return this.noted(running
        ? { kind: 'context', contextRunning: true, title: t`Current request context`, lines: [t`No active planner request is available yet.`] }
        : { kind: 'info', title: t`Context preview is unavailable.`, lines: [t`Choose a provider in Settings, then run /context again. No request was sent.`] }, undefined);
    }
    this.noted({
      ...contextNote({ promptTokens: request.meter.promptTokens, layers: request.preview.layers,
        dropped: request.preview.layers.flatMap((layer) => layer.drops.map((drop) => `${drop.label}: ${drop.text}`)) }),
      title: running ? t`Current request context` : t`The next request would send about ${{ tokens: formatCount(request.meter.promptTokens) }} tokens`, requestContext: request, contextRunning: running,
    }, undefined);
  }

  contextChoices() {
    return contextChoices(this.session.state, this.withheldNow());
  }

  async previewRequest(intent: string, options: SubmitOptions = {}): Promise<RequestContextPreview | null> {
    const contextOverrides = copyContext(options.contextOverrides);
    const loop = await this.harnessLoop();
    const pinned = this.providers.resolveForRole?.('chat', 'plan');
    const profile = pinned?.profile ?? this.providers.active();
    if (profile === undefined) return null;
    return this.sessionFor('chat', loop).previewRequest(intent, {
      contextOverrides,
      ...(options.attachments === undefined ? {} : { attachments: options.attachments }),
      preload: loop.preloadFor(this.activeNode()),
      profileId: profile.id,
      ...(pinned?.model === undefined ? {} : { model: pinned.model }),
      ...(pinned?.thinking === undefined ? {} : { thinking: pinned.thinking }),
    });
  }

  /** Clears what the last slash command said under the Intent box. */
  dismissCommandNote(): void {
    this.commandGeneration++;
    if (this.commandNote === null) return;
    this.noted(null, undefined);
  }

  /** What a slash command reads of the project: the documents the agent may see, by title, and the saved export recipes. */
  private slashContext() {
    const state = this.session.state;
    return {
      resolve: docResolverFor(state, this.withheldNow()),
      recipes: (state.manifest.recipes ?? []).map((recipe) => ({ name: recipe.name, format: recipe.format })),
    };
  }

  trySubmit(intent: string, options: SubmitOptions = {}, plan?: { readonly steps: readonly PlanStep[] }):
    { readonly started: false } | { readonly started: true; readonly report: Promise<TurnReport | null> } {
    if (this.state.kind !== 'idle' || this.busy || this.sessionSave.failure !== null) return { started: false };
    return { started: true, report: plan === undefined ? this.submit(intent, options) : this.submitPlan(intent, plan, options) };
  }

  /**
   * A recurring task's plan as the plan of a turn of its own (agent-harness §12): checked and drafted as a planner's is, and its card
   * is the writer's. `options` carries the task's role, mode and call cap.
   */
  async submitPlan(intent: string, plan: { readonly steps: readonly PlanStep[] }, options: SubmitOptions = {}): Promise<TurnReport | null> {
    options = { ...options, contextOverrides: copyContext(options.contextOverrides) };
    return this.turnWith(intent, options, (agent, turn) =>
      agent.submitPlan(intent, plan, {
        ...turn,
        ...(options.forcePlan === true ? { forcePlan: true } : {}),
        ...(options.readsWithoutCard === true ? { readsWithoutCard: true } : {}),
        ...(options.hiddenFromPlanner === true ? { hiddenFromPlanner: true } : {}),
      }),
    );
  }

  /**
   * Runs a macro (extensibility.md §10): the writer's values go into its steps, and the plan that comes out is a turn of its own, named by
   * the macro. It is checked again here (`expandMacro` runs `checkMacro`), so a macro that no longer fits the tools is refused in words
   * and nothing starts. A macro that only reads runs at once; one that writes shows its card with every step, even a single reversible one, and
   * the card is decided like any other: the mode, the rules and the gate see these steps as they see a planner's.
   */
  runMacro(macroId: string, values: Record<string, unknown>, contextOverrides?: ContextOverrides): { readonly started: true } | { readonly started: false; readonly problem: string } {
    const macro = this.session.macros().find((candidate) => candidate.id === macroId);
    if (macro === undefined) return { started: false, problem: t`That macro is not in the project any more.` };
    if (this.busy) return { started: false, problem: t`A turn is running. Wait for it to end, or stop it, then run the macro.` };
    const plan = expandMacro(macro, values);
    if (!plan.ok) return { started: false, problem: plan.error.message };
    const checked = checkMacro(macro);
    if (!checked.ok) return { started: false, problem: checked.error.message };
    void this.submitPlan(macroIntent(macro), plan.value, {
      contextOverrides,
      command: macroCommandName(macro.slug),
      forcePlan: checked.value.risk !== 'read',
      readsWithoutCard: true,
      hiddenFromPlanner: true,
    });
    return { started: true };
  }
}
