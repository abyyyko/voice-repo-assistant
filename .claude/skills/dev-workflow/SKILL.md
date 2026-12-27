---
name: dev-workflow
description: Structured development workflow inspired by Garry Tan's gstack. Use for sizable new features or design decisions (NOT for small fixes such as copy changes or single-venue tweaks). Use when the user wants to build a feature, start a project, do a code review, or ship code with a disciplined Think → Plan → Build → Review → Test → Ship process. 日本語の依頼でも使う: 「機能を追加して」「実装して」「設計して」「画面/ページ/APIを追加」「Issue に着手」など、複数ファイルにまたがる変更や設計判断を伴う作業。Triggers on phrases like "start a project", "build a feature", "dev workflow", "ship code", "code review workflow", "plan and build", "structured development".
---

# Dev Workflow — Structured Development Sprint

> **このリポジトリでの補足**
> - 各フェーズ完了時にユーザー確認を取り、実装は小さい単位で進める（`CLAUDE.md` 準拠）。
> - 作業は `CLAUDE.md` の指定どおり worktree の作業ブランチで行う（main へ直接コミットしない）。`DESIGN.md` / `PLAN.md` はその直下に置き、コミットしない。
> - Shipフェーズは「テスト → 作業ブランチへコミット → push して PR を作り、squash merge」とし、コミット・push・マージは `CLAUDE.md` に従い各段階でユーザーに確認する。
> - コミットメッセージは `CLAUDE.md` の形式（日本語、`<type>: [#NN] 内容`）。
> - Review・Test は、変更が音声入出力に関わる場合、実機（ブラウザ・スマホ）での確認が必要なことをユーザーに伝える。
> - 開始時に `LEARNINGS.md` を読み、過去の詰まりを避ける。Ship完了後に、詰まった点・効いた点があれば1〜2行で追記する（なければ追記しない）。同種が3件たまったらこの補足へ1ルールとして昇格し、元の記録は削除する。

A 6-phase development process that turns a vague idea into shipped code. Each phase has a clear role, a defined output, and feeds into the next. Run phases sequentially or skip ahead when context is clear.

## Phases

| # | Phase | Role | Output |
|---|-------|------|--------|
| 1 | **Think** | YC Office Hours Coach | `DESIGN.md` |
| 2 | **Plan** | Eng Manager | `PLAN.md` |
| 3 | **Build** | Implementer | Code + Tests |
| 4 | **Review** | Staff Engineer | Review Report |
| 5 | **Test** | QA Lead | Bug Report + Fixes |
| 6 | **Ship** | Release Engineer | Commit / Merge |

## How to Use

### Full Sprint (recommended for new features)

```bash
# Start from scratch
"I want to build X" → run all 6 phases

# Or ask me:
"Run dev-workflow on [feature description]"
```

I will walk through each phase in the main session, using the prompts in `references/prompts.md`. Review uses a fresh subagent so the diff is read without the builder's assumptions.

### Partial Sprint

Skip phases when you already have context:

- "Skip think, I have DESIGN.md" → start from Plan
- "Just review and ship this branch" → run Review → Test → Ship
- "I need a design review" → run Phase 2 (Plan) only

### Single Phase

Any phase can run standalone; ask for it by name (for example, "run the Review phase").

## Phase Details

### Phase 1: Think (YC Office Hours)

**Goal:** Reframe the problem before writing code.

In the main session (the questions need the user), follow the Think prompt from `references/prompts.md`:

1. Ask about the real pain, not just the feature request
2. Challenge the framing — "You said X but you actually need Y"
3. Compare implementation approaches where there is a real choice
4. Recommend the smallest one that solves the problem
5. Write `DESIGN.md` with the distilled product vision

**Key rule:** Listen to the pain, not the feature request. The user says "daily briefing app" but means "personal chief of staff AI."

### Phase 2: Plan (Eng Manager)

**Goal:** Lock architecture before building.

Following the Plan prompt, read `DESIGN.md` and produce `PLAN.md` containing:

1. Architecture diagram (ASCII)
2. Data flow and state machines
3. File structure and module boundaries
4. Test strategy and failure modes
5. Milestone breakdown (what ships first)

**Key rule:** No code until the plan is approved. Challenge scope ruthlessly.

### Phase 3: Build (Implementer)

**Goal:** Write code from PLAN.md.

In the main session, read `PLAN.md` and:

1. Implements each milestone in order
2. Writes tests alongside code (aim for >80% coverage)
3. Proposes one commit per milestone and commits after the user confirms
4. Updates PLAN.md with implementation notes

**Key rule:** Follow the plan. If the plan is wrong, update PLAN.md first, then code.

### Phase 4: Review (Staff Engineer)

**Goal:** Find bugs that pass CI but blow up in production.

Spawn a fresh subagent with the Review prompt. It:

1. Reads the diff against main/develop
2. Catches logic errors, race conditions, edge cases
3. Lists obvious fixes (formatting, unused imports) for the main session to apply
4. Flags completeness gaps and security concerns
5. Writes a review report

**Key rule:** Look for what tests miss. This bot reads private repositories and answers over a LAN, so check authentication, secret reading, and data leaving the LAN.

### Phase 5: Test (QA Lead)

**Goal:** Test like a user, not like a developer.

Following the Test prompt:

1. Opens the app in a headless browser
2. Clicks through every user flow
3. Tests edge cases and error states
4. Reports bugs with reproduction steps
5. Auto-fixes and generates regression tests

**Key rule:** The user doesn't read code. Click the buttons. Break things.

### Phase 6: Ship (Release Engineer)

**Goal:** One command to production.

Run in main session:

1. Verify clean working tree
2. Run full test suite
3. Audit test coverage
4. Commit on the work branch (merge only after user approval)
5. Update project docs

**Key rule:** If tests fail, don't ship. Fix first.

## Output Files

All phase outputs go to the project root:

- `DESIGN.md` — Product vision from Think phase
- `PLAN.md` — Architecture and milestones from Plan phase
- Review reports are written to stdout (capture in conversation)
- Test reports are written to stdout

Clean up output files after shipping if not needed long-term.
