# Evals

Measurements that tests cannot give: what a change costs in recall, and what the codebase costs an agent to
work in. Modelled on Hermes Agent's `evals/` (https://github.com/NousResearch/hermes-agent, MIT). Nothing here
ships in the app, and neither eval touches your real data.

## `compaction/run.py` - what "Compact this chat" costs in recall

Runs JARVIS's own `compact_session` on a throwaway copy of a chat, asks a fresh model questions about the folded
region using only what the chat keeps, and grades the answers 2/1/0 against gold. The `uncompacted` arm is the
ceiling. Any OpenAI-compatible endpoint works; a local Ollama model makes a run free.

```bash
python evals/compaction/run.py --synthetic 40 --base-url http://127.0.0.1:11434/v1 \
    --model qwen2.5-coder:32b --num-ctx 16384 --out evals/compaction/results/run1
python evals/compaction/run.py --transcript my-chat-copy.json --questions 12 --base-url ... --model ... --out ...
```

`--synthetic N` builds an N-turn chat with facts planted where compaction folds, with known answers.
`--transcript` takes `{"messages": [...]}` exported from a COPY of a real chat; questions are generated once
and cached in `--out/questions.json` so reruns compare like with like. Results are `scorecard.json`,
`answers.json` and the summary itself. Real transcripts and results are git-ignored.

Three arms: `compacted` answers from the summary alone; `compacted+search` answers from the summary and, only
when that answer is "unknown", picks keywords and searches the chat's compacted messages once
(`search_sessions` with `this_chat`, the way back in the summary now points the model to, as Hermes's does);
`uncompacted` is the ceiling. `--facts N` plants more facts than a summary can keep. An answer containing the
gold answer verbatim is scored correct without asking the judge, which once marked "Dmitri" wrong against gold
"Dmitri". The region check that needs no model runs with the normal tests (`CompactionRegionTests`).

Runs on qwen2.5-coder:32b, 2026-09-23. 40 turns, 8 facts: compacted 87.5% (777 context tokens) vs 100%
uncompacted (1,139); the lost fact was a personal aside. Later runs with 8 and with 40 facts in 120 turns: the
summary kept 39-40 of 40, so the search arm rarely had to search. The one miss exposed that the archive search
required every keyword ("job queue chosen" found nothing against "the job queue"); it now falls back to any
keyword, ranked. A recovery through search is not yet shown live: qwen's summaries keep nearly every planted
fact, so a harder transcript (a real long chat) is the next test.

## `codebase_navigability/static_metrics.py` - what the code costs an agent to navigate

Offline and standard-library only (Hermes's version needs radon and tiktoken). Reports lines split into
code/comment/docstring/blank, file and function sizes, cyclomatic complexity, nesting, if/elif ladders and the
first-party import graph with its cycles, and flags the roadmap's split thresholds: a file over 2,000 lines, a
function over 300 lines or complexity 30, an if/elif ladder of four or more. Pass `--baseline` a previous
result to hold a refactor to numbers.

```bash
python evals/codebase_navigability/static_metrics.py . head --out out/
python evals/codebase_navigability/static_metrics.py . after --baseline out/head.json
```

## `direct_answers/` - replies that answer instead of narrating (2.4.0, Chat section 1)

`prompts.json` holds 30 paired prompts in five kinds (short answers, coding, creative, detailed reports, failures),
each with what the model knows when it replies and two written replies: one narrating the work, one direct.
`score.py` scores replies offline, with no model: narration sentences (counted apart from length, so a long
requested report is not penalised), whether the first sentence carries the answer, at most three sentences for
a simple task, success claimed while a check failed (or a failed check left unsaid), requested detail lost,
and the links and caveats a case needs. The targets: at least 90% of simple tasks within three sentences, no
unsupported success claim, no requested detail lost. `scripts/test_direct_answers_eval.py` runs it with the
normal tests: every direct reply meets the targets and every narrating one fails.

```bash
python evals/direct_answers/score.py
python evals/direct_answers/run.py            # dry run: the requests it would send, nothing called
python evals/direct_answers/run.py --send --provider claude --model claude-sonnet-5-5 --out evals/direct_answers/results/run1
python evals/direct_answers/run.py --send --provider openai --base-url http://127.0.0.1:11434/v1 --model qwen2.5-coder:32b --out ...
```

`run.py` sends the same 30 prompts twice with Kairos's own system prompt and direct reply style: once as it
ships, once with host feature `direct_answers` on (`core/system_prompt.py` `DIRECT_ANSWER_RULES`), and scores
both. It has not been run yet: a run makes paid calls (60 per model), or uses a local model.

## `side_by_side/run.py` - do replies look alike from every model

Eight made-up prompts (`prompts.json`), each one real turn of a new chat on empty data, through Kairos's own system
prompt: Claude and Codex on the signed-in CLIs, never an API key, and a local model that is already installed. The
replies are saved in `scripts/fixtures/side-by-side-replies.json`; `ui-smoke --side-by-side-only` draws them beside
each other in Night and Parchment and checks that every model's reply has the same shapes and shows no raw markup.
`--before` runs them without the `reply_shapes` rule. Real model calls, so only with `--send`.

## `tool_results/run.py` - does a shortened tool result cost an answer

Asks the same questions about made-up long logs, files and connector results twice: with the plain excerpt and with the
digest (host features `tool_result_digest`, `tool_result_digest_more` (off), `tool_result_range_merge`). Prints how many answers
were right, how many pages the model read and how many characters it was sent. Real turns, on a subscription sign-in.
