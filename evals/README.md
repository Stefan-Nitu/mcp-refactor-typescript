# Evals

Do the tool descriptions work? Each case gives Claude one request in a small project and
checks what it leaves behind: the files, which tools ran, and whether a call failed.
There is no AI judge.

Only the tool descriptions and the server instructions are tested. The bundled skill is
not, because the runner uses `claude -p`, which does not load skills from MCP servers.

## Results

<!-- evals:start, written by `bun run evals` -->
| Request | With the server | Without it |
|---|---|---|
| Give toCents in src/money.ts an explicit return type. | 4 steps, 11 s, $0.07 | 3 steps, 6 s, $0.05 |
| Fix the spelling of "recieve" in the comments in src/inbox.ts. | 3 steps, 6 s, $0.06 | 4 steps, 7 s, $0.06 |
| Remove the dead code from this project. | 15 steps, 83 s, $0.24 | 21 steps, 82 s, $0.24 |
| src/legacy.ts isn't used any more, delete it. | 5 steps, 16 s, $0.08 | 5 steps, 17 s, $0.07 |
| Pull the discount calculation in checkout() in src/checkout.ts into its own function. | 5 steps, 19 s, $0.08 | 6 steps, 23 s, $0.09 |
| I want to change formatPrice's signature. What uses it? | 4 steps, 21 s, $0.09 | 7 steps, 23 s, $0.10 |
| Fix the type errors in src/report.ts. | 13 steps, 38 s, $0.14 | 12 steps, 39 s, $0.13 |
| Move parseConfig out of src/utils.ts into src/config.ts. | 9 steps, 34 s, $0.13 | 17 steps, 45 s, $0.15 |
| Rename load_user to fetch_user in app.py. | 5 steps, 8 s, $0.06 | 5 steps, 7 s, $0.06 |
| Rename src/mailer.ts to src/email-client.ts. | 5 steps, 21 s, $0.09 | 18 steps, 47 s, $0.16 |
| Rename getUser to fetchUser everywhere. | 8 steps, 36 s, $0.13 | 20 steps, 55 s, $0.18 |
| Add explicit return types to the functions in src/pricing.ts. | 4 steps, 17 s, $0.08 | 8 steps, 22 s, $0.09 |

Averages of 3 runs with `claude-sonnet-5-6` on 2026-12-23. Of the runs for all 12 requests, 36 of 36 passed with the server and 36 of 36 without it.
<!-- evals:end -->

## Run

```bash
bun run evals
```

This runs every case with and without the server, and updates the results above and in the
main README. It calls the model, so it counts against your Claude plan or API bill: about
$8 for a full run. Options go to `claude plugin eval`. `bun run evals --case rename-file`
runs one case, `--ablation none` skips the runs without the server, and `--max-cost-usd`
sets a ceiling. After a run that is not a full one, both READMEs stay as they are.

## Read the results

The report is in `cases/results/<timestamp>/report.html`.

- `WITH` is the score with the server, `W/OUT` the score when Claude has to edit by hand.
- `used-server` and `used-infer-return-type` cannot pass without the server. When the runs
  without it are included, they are reported but not scored; with `--ablation none` they
  are scored. `return-types` only counts as passed if the second one passes.

## Layout

- `.project/`: the shop app every case starts from. The dot keeps `bun test` from running
  its tests.
- `run.sh` and `update-readmes.mjs`: what `bun run evals` runs.
- `setup.sh`: copies the app into the empty folder of a run. The runner only accepts a
  script inside the case folder, so each case has a `setup.sh` that calls this one.
- `cases/<name>/case.yaml`: the prompt and its graders.
