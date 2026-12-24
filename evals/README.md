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
| Rename getUser to fetchUser everywhere. | 4 steps, 13 s, $0.08 | 19 steps, 44 s, $0.15 |
| Move parseConfig out of src/utils.ts into src/config.ts. | 6 steps, 18 s, $0.09 | 18 steps, 46 s, $0.15 |
| Move src/money.ts, src/pricing.ts and src/checkout.ts into a new folder src/billing. | 3 steps, 15 s, $0.08 | 14 steps, 40 s, $0.13 |
| Rename src/mailer.ts to src/email-client.ts. | 3 steps, 11 s, $0.07 | 13 steps, 36 s, $0.12 |
| Sort the imports in the files in src/routes, and remove the ones that are not used. | 7 steps, 39 s, $0.14 | 15 steps, 64 s, $0.21 |
| Move src/notifications.ts and its test into src/email/. | 4 steps, 20 s, $0.08 | 11 steps, 33 s, $0.11 |
| Add explicit return types to the functions in src/pricing.ts. | 4 steps, 11 s, $0.07 | 9 steps, 22 s, $0.09 |
| Remove everything that is unused in src/shipping.ts. | 4 steps, 25 s, $0.10 | 8 steps, 37 s, $0.12 |
| Remove the dead code from this project. | 8 steps, 60 s, $0.19 | 11 steps, 70 s, $0.21 |
| Fix the type errors in src/report.ts. | 9 steps, 33 s, $0.12 | 12 steps, 39 s, $0.13 |
| src/legacy.ts isn't used any more, delete it. | 5 steps, 17 s, $0.08 | 6 steps, 21 s, $0.08 |
| Pull the discount calculation in checkout() in src/checkout.ts into its own function. | 4 steps, 13 s, $0.07 | 5 steps, 17 s, $0.08 |
| I want to change formatPrice's signature. What uses it? | 4 steps, 18 s, $0.08 | 5 steps, 21 s, $0.09 |
| Rename load_user to fetch_user in app.py. | 4 steps, 7 s, $0.06 | 5 steps, 7 s, $0.06 |
| Fix the spelling of "recieve" in the comments in src/inbox.ts. | 5 steps, 8 s, $0.06 | 5 steps, 8 s, $0.06 |
| Give the 200 in src/checkout.ts a name. | 5 steps, 12 s, $0.07 | 5 steps, 11 s, $0.07 |
| Give toCents in src/money.ts an explicit return type. | 3 steps, 8 s, $0.06 | 3 steps, 7 s, $0.09 |

Averages of 3 runs with `claude-sonnet-5-6` on 2026-12-24. 51 of 51 runs passed with the server and 51 of 51 without it.
<!-- evals:end -->

## Run

```bash
bun run evals
```

This runs every case with and without the server, and updates the results above and in the
main README. It calls the model, so it counts against your Claude plan or API bill: about
$11 for a full run. Options go to `claude plugin eval`. `bun run evals --case rename-file`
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
  its tests. `run.sh` installs what it depends on, once, because the runs have no network.
- `run.sh` and `update-readmes.mjs`: what `bun run evals` runs.
- `setup.sh`: copies the app into the empty folder of a run. The runner only accepts a
  script inside the case folder, so each case has a `setup.sh` that calls this one.
- `cases/<name>/case.yaml`: the prompt and its graders.
