# CopyTerminal Workflow Prompts

## Recommended: Guide Prompt

Click Guide Prompt beside Find in the application toolbar to copy the comprehensive collaboration guide directly to the system clipboard.

Paste or attach the copied text to a new conversation or an ongoing conversation whose behavior needs correction.

The application combines guide-prompt.md with a generated header containing the running version, platform, runtime and registered capabilities.

Copying the guide does not execute its examples, start an Agent run, change the selected root, or replace input, output or History.

## Instruction architecture

- plan/SystemPrompt.txt: Compact persistent project instructions and documentation discovery.
- guide-prompt.md: Detailed collaboration workflow, examples, verification and recovery guidance.
- Agent Help: Authoritative current tool syntax, arguments and behavior.

Install the compact SystemPrompt in the project's instruction settings. Use Guide Prompt as an on-demand onboarding or correction message.

The detailed guide has no 8000-character project-instruction limit. Keep it focused, accurate and consistent with current Help.

## Specialized workflow prompts

The following optional prompts remain useful for correcting a specific behavioral problem without supplying the complete guide.

They supplement the current CopyTerminal project instructions. They do not replace the tool protocol, repository-specific requirements or safety rules.

## Available prompts

| File | When to use |
|---|---|
| workflow-reset.txt | The overall workflow has deteriorated or a new conversation needs guidance. |
| batch-sizing.txt | The agent produces excessively small batches or requires too many execution round trips. |
| inspection-to-implementation.txt | The agent repeatedly reads files without progressing toward implementation. |
| response-style.txt | Responses become too verbose, too minimal or visually cluttered. |
| verification-and-progress.txt | The agent neglects testing, progress tracking, restart requirements or completion checks. |

## Usage

Copy the contents of the appropriate text file into the ongoing ChatGPT conversation.

Start with workflow-reset.txt if several problems occur simultaneously.

Use a specialized prompt when only one aspect of the workflow needs correction.

There is no need to start a new conversation or repeat information the agent already possesses.

These files are intended as on-demand conversation prompts, not as additional mandatory project instructions. Keeping them separate avoids consuming the project instruction character budget.

## Intended workflow

1. Inspect relevant current source and repository state.
2. Identify the next coherent implementation stage.
3. Briefly explain the approach and important decisions.
4. Supply a substantial, guarded execution batch.
5. Inspect actual execution results.
6. Fix failures or proceed to the next implementation stage.
7. Verify automated tests and relevant application behavior.
8. Update documentation and commit when authorized.
9. Continue with the next task.

The objective is efficient, reliable progress with enough explanation to understand and review the implementation.

Avoid optimizing for either the largest possible batch or the smallest possible change. Optimize for useful, independently verifiable implementation stages.